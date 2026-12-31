/**
 * "Same as one I already track" (#2247), for an Apple Health medication.
 *
 *   GET    what it can be merged into, and what is merged into this one.
 *          With `?into=<id>` also what confirming would do.
 *   POST   merge it into `into`, if the counts are still the confirmed ones.
 *   DELETE take the merge back; `{id}` is the merged medication.
 *
 * The owner, or the guardian of a managed profile: it changes under which
 * medication a dose history is kept, like deleting one.
 */
import { NextRequest } from "next/server";

import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import {
  apiError,
  apiSuccess,
  getClientIp,
  returnAllZodIssues,
} from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { auditLog } from "@/lib/auth/audit";
import { enqueueWalletRefresh } from "@/lib/emergency-card/wallet-pass/queues";
import { withIdempotency } from "@/lib/idempotency";
import { annotate } from "@/lib/logging/context";
import { afterMedicationChange } from "@/lib/medications/after-dose-change";
import {
  enqueueSupplementNutrientRecompute,
  medicationHasComposition,
} from "@/lib/medications/ingredients/recompute-job";
import {
  MERGE_REFUSALS,
  mergeCandidates,
  mergeMedication,
  MergeRefused,
  previewMerge,
} from "@/lib/medications/merge/merge";
import {
  mergesInto,
  separateMedication,
} from "@/lib/medications/merge/separate";
import {
  mergeMedicationQuerySchema,
  mergeMedicationSchema,
} from "@/lib/validations/medication-merge";

export const dynamic = "force-dynamic";

type RouteParams = { params: Promise<{ id: string }> };

function refusal(err: unknown): Response {
  if (!(err instanceof MergeRefused)) throw err;
  const { errorCode, status, message } = MERGE_REFUSALS[err.reason];
  annotate({ meta: { "medication.merge.refused": err.reason } });
  return apiError(message, status, { errorCode });
}

/** The derived rows, the wallet pass and the other devices. */
async function settle(
  request: NextRequest,
  userId: string,
  medicationIds: string[],
): Promise<void> {
  afterMedicationChange(userId, request.headers.get("x-device-id"));
  const counted = await Promise.all(
    medicationIds.map((id) => medicationHasComposition(userId, id)),
  );
  if (counted.some(Boolean)) await enqueueSupplementNutrientRecompute(userId);
  await enqueueWalletRefresh(userId);
}

export const GET = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const { user } = await requireRecordAuth("guardian", "medications");
    const { id } = await params;
    const query = mergeMedicationQuerySchema.safeParse(
      Object.fromEntries(request.nextUrl.searchParams),
    );
    if (!query.success) return returnAllZodIssues(query.error, 422);
    const { into } = query.data;
    try {
      const { candidates, suggestedId } = await mergeCandidates(user.id, id);
      return apiSuccess({
        candidates,
        suggestedId,
        merged: await mergesInto(user.id, id),
        preview: into
          ? await previewMerge({ user, fromId: id, intoId: into })
          : null,
      });
    } catch (err) {
      return refusal(err);
    }
  },
);

export const POST = apiHandler(
  withIdempotency<[NextRequest, RouteParams]>(postMerge),
);

async function postMerge(
  request: NextRequest,
  { params }: RouteParams,
): Promise<Response> {
  const { user } = await requireRecordAuth("guardian", "medications");
  const { id } = await params;
  const parsed = await parseJsonBody(request, mergeMedicationSchema, {
    maxBytes: 4 * 1024,
    errorCode: "medications.merge.invalid",
  });
  if (!parsed.ok) return parsed.error;
  const { into, expected } = parsed.data;
  try {
    await mergeMedication({ user, fromId: id, intoId: into, expected });
  } catch (err) {
    return refusal(err);
  }
  await auditLog("medication.merge", {
    userId: user.id,
    ipAddress: getClientIp(request),
    details: {
      medicationId: into,
      mergedMedicationId: id,
      moved: expected.moved,
      joined: expected.joined,
    },
  });
  annotate({
    action: {
      name: "medication.merge",
      entity_type: "medication",
      entity_id: into,
    },
    meta: { moved: expected.moved, joined: expected.joined },
  });
  await settle(request, user.id, [id, into]);
  return apiSuccess({ medicationId: into });
}

export const DELETE = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const { user } = await requireRecordAuth("guardian", "medications");
    const { id } = await params;
    let intoId: string;
    try {
      ({ intoId } = await separateMedication(user.id, id));
    } catch (err) {
      return refusal(err);
    }
    await auditLog("medication.separate", {
      userId: user.id,
      ipAddress: getClientIp(request),
      details: { medicationId: id, separatedFromId: intoId },
    });
    annotate({
      action: {
        name: "medication.separate",
        entity_type: "medication",
        entity_id: id,
      },
    });
    await settle(request, user.id, [id, intoId]);
    return apiSuccess({ medicationId: id });
  },
);
