/**
 * `POST /api/encounters/{id}/questions` — write down one question for a
 * planned visit.
 *
 * MANAGE like the visit edit: a question is a change to a visit that exists.
 * The rules (planned visits only, the cap, the order) live in
 * `src/lib/encounters/question-writes.ts`. The audit row names ids and a
 * count, never the text. A repeat under the app's own `externalId` answers 200
 * with the stored question and files nothing; of a question deleted since, the
 * shared 410.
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
import { deletedInHealthLogRefusal } from "@/lib/sync/tombstone-repost-response";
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

  const outcome = await prisma.$transaction((tx) =>
    addQuestion(tx, { userId: user.id, encounterId: id }, parsed.data),
  );
  if (typeof outcome === "string") return questionRefusal(outcome);
  if ("deletedId" in outcome) {
    return deletedInHealthLogRefusal("encounterQuestion", outcome.deletedId);
  }
  const { created, result } = outcome;
  if (!created) {
    annotate({ action: { name: "encounter.question.repeat" } });
    return apiSuccess(result);
  }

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
