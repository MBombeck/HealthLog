import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import {
  apiSuccess,
  apiError,
  getClientIp,
  returnAllZodIssues,
  safeJson,
  sanitiseZodIssues,
} from "@/lib/api-response";
import { updateIntakeEventSchema } from "@/lib/validations/medication";
import {
  findEditableIntakeEvent,
  updateIntakeEvent,
} from "@/lib/medications/update-intake-event";
import {
  deleteIntakeEvent,
  findDeletableIntakeEvent,
  readUndoPrecondition,
} from "@/lib/medications/delete-intake-event";
import { CHANGED_SINCE_SEEN } from "@/lib/medications/scheduling/slot-move";
import { NextRequest } from "next/server";
import { auditLog } from "@/lib/auth/audit";
import { withIdempotency } from "@/lib/idempotency";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

type RouteParams = { params: Promise<{ id: string; eventId: string }> };

// Both writes answer a repeat under the same `Idempotency-Key` with the first
// answer: after a lost one, the version the client names is no longer the
// row's, and its own edit read as somebody else's change (409) or as a dose
// that is gone (404).
export const PUT = apiHandler(
  withIdempotency<[NextRequest, RouteParams]>(async (request, { params }) => {
    // v1.37.0 — MANAGE. Correcting a dose tombstones the original and
    // re-creates it on the corrected slot, so the write is reconstructable by
    // the rows; what it must not do is restamp where the dose came from.
    const { user, authMethod } = await requireRecordAuth(
      "manage",
      "medications",
    );

    const { id, eventId } = await params;

    const event = await findEditableIntakeEvent({
      userId: user.id,
      medicationId: id,
      eventId,
    });
    if (!event) {
      return apiError("Intake not found", 404);
    }

    const { data: body, error: jsonError } = await safeJson(request, {
      maxBytes: 64 * 1024,
    });

    if (jsonError) return jsonError;
    const parsed = updateIntakeEventSchema.safeParse(body);
    if (!parsed.success) {
      // v1.4.43 — per-event update hot path; multi-issue 422 +
      // audit breadcrumb keyed
      // `medications.intake.event.update.validation-failed`.
      const issues = sanitiseZodIssues(parsed.error.issues);
      annotate({
        action: { name: "medications.intake.event.update.validation-failed" },
        meta: {
          issue_count: issues.length,
          medication_id: id,
          event_id: eventId,
        },
      });
      // v1.37.0 — through `auditLog()` rather than a bare `prisma.auditLog
      // .create`, because that helper is the only writer that stamps
      // `actorUserId`. Filed under the resolved record either way; without the
      // stamp a manager's malformed payload would read as the owner's own.
      fireAndForget(
        () =>
          auditLog("medications.intake.event.update.validation-failed", {
            userId: user.id,
            details: {
              issues,
              medicationId: id,
              eventId,
            },
          }),
        { action: "audit.log.write" },
      );
      return returnAllZodIssues(parsed.error, 422);
    }

    const outcome = await updateIntakeEvent({
      user,
      medicationId: id,
      eventId,
      event,
      takenVia: authMethod === "bearer" ? "APP" : "WEB",
      data: parsed.data,
      ipAddress: getClientIp(request),
      originDeviceToken: request.headers.get("x-device-id"),
    });
    if (!outcome.ok) {
      return apiError(
        outcome.message,
        "status" in outcome ? outcome.status : 422,
        {
          errorCode: outcome.errorCode,
          ...("meta" in outcome && outcome.meta),
        },
      );
    }

    return apiSuccess(outcome.row);
  }),
);

export const DELETE = apiHandler(
  withIdempotency<[NextRequest, RouteParams]>(async (request, { params }) => {
    // v1.37.0 — MANAGE. Soft delete: the row stays, the sync feed carries the
    // tombstone, and the inventory stamp is refunded.
    const { user } = await requireRecordAuth("manage", "medications");

    const { id, eventId } = await params;

    // An undo names the version of the row it saw. When another writer
    // changed the row since (a pill box take this tap converged onto), the
    // undo would remove a dose that is not its own: 409, nothing deleted. A
    // precondition that is sent but unreadable is refused, never ignored: an
    // undo that dropped it would go through unchecked.
    const precondition = readUndoPrecondition(request.nextUrl.searchParams);
    if (!precondition.ok) {
      return apiError(precondition.message, 422, {
        errorCode: "medications.intake.invalidPrecondition",
      });
    }
    const { expectedSyncVersion, expectedIdempotencyKey } = precondition;

    const event = await findDeletableIntakeEvent({
      userId: user.id,
      medicationId: id,
      eventId,
    });
    if (!event) {
      return apiError("Intake not found", 404);
    }

    const deleted = await deleteIntakeEvent({
      user,
      medicationId: id,
      eventId,
      event,
      expectedSyncVersion,
      expectedIdempotencyKey,
      ipAddress: getClientIp(request) ?? "unknown",
      originDeviceToken: request.headers.get("x-device-id"),
    });
    if (deleted === "changedSinceSeen") {
      const { message, status, errorCode } = CHANGED_SINCE_SEEN;
      return apiError(message, status, { errorCode });
    }

    return apiSuccess({ deleted: true });
  }),
);
