/**
 * `POST /api/encounters/{id}/questions` — write down one question for a
 * planned visit.
 *
 * MANAGE like the visit edit: a question is a change to a visit that exists.
 * The rules (planned visits only, the cap, the order) live in
 * `src/lib/encounters/question-writes.ts`. The audit row names ids and a
 * count, never the text.
 */
import { NextRequest } from "next/server";

import { prisma } from "@/lib/db";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { parseJsonBody } from "@/lib/api/body";
import { apiSuccess, getClientIp } from "@/lib/api-response";
import { auditLog } from "@/lib/auth/audit";
import { addQuestion, questionRefusal } from "@/lib/encounters/question-writes";
import { withIdempotency } from "@/lib/idempotency";
import { annotate } from "@/lib/logging/context";
import { encounterQuestionCreateSchema } from "@/lib/validations/encounter-questions";

type RouteParams = { params: Promise<{ id: string }> };

export const POST = apiHandler(
  withIdempotency<[NextRequest, RouteParams]>(postQuestion),
);

async function postQuestion(
  request: NextRequest,
  { params }: RouteParams,
): Promise<Response> {
  const { user } = await requireRecordAuth("manage", "profile");
  const { id } = await params;

  const parsed = await parseJsonBody(request, encounterQuestionCreateSchema, {
    maxBytes: 16 * 1024,
    errorCode: "encounter.invalid",
  });
  if (!parsed.ok) return parsed.error;

  const result = await prisma.$transaction((tx) =>
    addQuestion(tx, { userId: user.id, encounterId: id }, parsed.data),
  );
  if (typeof result === "string") return questionRefusal(result);

  await auditLog("encounter.questions.update", {
    userId: user.id,
    ipAddress: getClientIp(request),
    details: {
      encounterId: id,
      questionId: result.question.id,
      change: "added",
      questionCount: result.questions.length,
    },
  });
  annotate({
    action: {
      name: "encounter.question.create",
      entity_type: "encounter",
      entity_id: id,
    },
    meta: { questions: result.questions.length },
  });

  return apiSuccess(result, 201);
}
