/**
 * `PATCH  /api/encounters/{id}/questions/{questionId}` — change one question's
 *         text, its done flag or its place; what the body leaves out stays.
 * `DELETE /api/encounters/{id}/questions/{questionId}` — remove it for good.
 *         One already gone answers 200, so a repeat is safe.
 *
 * Both answer with the whole list, which is how a second device's questions
 * arrive. Rules and audit as on the create beside this route.
 */
import { NextRequest } from "next/server";

import { prisma } from "@/lib/db";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { parseJsonBody } from "@/lib/api/body";
import { apiSuccess, getClientIp } from "@/lib/api-response";
import { auditLog } from "@/lib/auth/audit";
import {
  questionRefusal,
  removeQuestion,
  updateQuestion,
} from "@/lib/encounters/question-writes";
import { annotate } from "@/lib/logging/context";
import {
  destroyedDetails,
  overwriteDetails,
} from "@/lib/sharing/audit-details";
import { encounterQuestionUpdateSchema } from "@/lib/validations/encounter-questions";

type RouteParams = { params: Promise<{ id: string; questionId: string }> };

export const PATCH = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const { user } = await requireRecordAuth("manage", "profile");
    const { id, questionId } = await params;

    const parsed = await parseJsonBody(request, encounterQuestionUpdateSchema, {
      maxBytes: 16 * 1024,
      errorCode: "encounter.invalid",
    });
    if (!parsed.ok) return parsed.error;

    const scope = { userId: user.id, encounterId: id, questionId };
    const outcome = await prisma.$transaction((tx) =>
      updateQuestion(tx, scope, parsed.data),
    );
    if (typeof outcome === "string") return questionRefusal(outcome);
    const { before, result } = outcome;

    await auditLog("encounter.questions.update", {
      userId: user.id,
      ipAddress: getClientIp(request),
      details: {
        encounterId: id,
        questionId,
        ...overwriteDetails({
          before,
          after: {
            done: result.question.done,
            index: result.questions.findIndex((q) => q.id === questionId),
          },
          redacted: parsed.data.text !== undefined ? ["text"] : [],
        }),
      },
    });
    annotate({
      action: {
        name: "encounter.question.update",
        entity_type: "encounter",
        entity_id: id,
      },
    });

    return apiSuccess(result);
  },
);

export const DELETE = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const { user } = await requireRecordAuth("manage", "profile");
    const { id, questionId } = await params;

    const scope = { userId: user.id, encounterId: id, questionId };
    const outcome = await prisma.$transaction((tx) =>
      removeQuestion(tx, scope),
    );
    if (typeof outcome === "string") return questionRefusal(outcome);
    const { removedFrom, list } = outcome;

    // A repeat of a delete that already landed removed nothing.
    if (removedFrom) {
      await auditLog("encounter.questions.update", {
        userId: user.id,
        ipAddress: getClientIp(request),
        details: {
          encounterId: id,
          ...destroyedDetails({
            model: "EncounterQuestion",
            id: questionId,
            // The words are sealed health text and stay out of this table.
            label: null,
            effectiveAt: removedFrom,
            extra: { questionCount: list.questions.length },
          }),
        },
      });
    }
    annotate({
      action: {
        name: "encounter.question.delete",
        entity_type: "encounter",
        entity_id: id,
      },
    });

    return apiSuccess(list);
  },
);
