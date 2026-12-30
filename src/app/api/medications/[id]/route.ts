import { editFromClient, medicationShaper } from "@/lib/medications/for-client";
import { apiHandler, requireAuth, requireRecordAuth } from "@/lib/api-handler";
import { apiSuccess, apiError, getClientIp } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { updateMedicationSchema } from "@/lib/validations/medication";
import { assertMedicationOwnership } from "@/lib/medications/route-guards";
import { readMedication } from "@/lib/medications/read-medication";
import { resolveMedicineRegistry } from "@/lib/medications/medicine-registry";
import { findMedicationForEdit } from "@/lib/medications/update-medication/preflight";
import { updateMedication } from "@/lib/medications/update-medication/update-medication";
import {
  deleteMedication,
  findMedicationForDelete,
} from "@/lib/medications/delete-medication";
import {
  archiveForOlderApp,
  archivesByDelete,
} from "@/lib/medications/archive-for-older-app";
import { NextRequest } from "next/server";
import { enqueueWalletRefresh } from "@/lib/emergency-card/wallet-pass/queues";

type RouteParams = { params: Promise<{ id: string }> };

export const GET = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const auth = await requireRecordAuth("read", "medications");
    const { user, actor, grantId } = auth;

    const { id } = await params;
    const body = await readMedication({
      user,
      grantId,
      id,
      // The caller's own registry (#1430): the person who opens the link.
      leafletRegistry: resolveMedicineRegistry(actor),
    });
    if (!body) {
      return apiError("Medication not found", 404);
    }

    const shape = await medicationShaper(auth, request);
    return apiSuccess(shape(body));
  },
);

export const PUT = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    // MANAGE, and the strongest candidate in the domain: a manager
    // administering somebody's regimen is the case the level exists for. What
    // it destroys is scheduling anchors, not history — the tombstone `where`
    // excludes every actioned row — and the previous cadence is the one
    // genuinely unrecoverable part, which is what C7 puts in the audit row.
    // The DELETE beside it is the owner's and a managed profile's guardian's.
    const auth = await requireRecordAuth("manage", "medications");
    const { user, actor, authMethod, grantId } = auth;

    const { id } = await params;
    // Route ownership check through the shared helper so the 404 leak shape
    // stays identical across every `[id]/**` handler. The edit still needs
    // `existing.active` for the pausedAt derivation, so it re-reads the
    // narrow pre-image after the guard passes.
    const guard = await assertMedicationOwnership(id, user.id);
    if (guard) return guard;
    const existing = await findMedicationForEdit(id);
    if (!existing) {
      return apiError("Medication not found", 404);
    }

    const parsed = await parseJsonBody(request, updateMedicationSchema, {
      maxBytes: 64 * 1024,
    });
    if (!parsed.ok) return parsed.error;

    const outcome = await updateMedication({
      user,
      grantId,
      authMethod,
      id,
      existing,
      data: editFromClient(parsed.data, existing, auth, request),
      ipAddress: getClientIp(request),
      leafletRegistry: resolveMedicineRegistry(actor),
    });
    if (!outcome.ok) {
      return apiError(outcome.message, outcome.status, outcome.meta);
    }

    await enqueueWalletRefresh(user.id);
    const shape = await medicationShaper(auth, request);
    return apiSuccess(shape(outcome.body));
  },
);

export const DELETE = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    // The owner rule: the owner, or the guardian of a managed profile
    // (#1615), since a profile has nobody else who could remove a medication
    // entered on it by mistake. An adult's delegate stays refused at every
    // level, MANAGE included, because the delete takes the dose history and
    // the ingest tokens with it. The audit row names the guardian as the
    // actor.
    const { user, actor, authMethod, grantId } = await requireAuth();

    const { id } = await params;
    // Ownership via the shared helper. The delete needs the medication name
    // for the audit-row detail; it is read after the guard passes.
    const guard = await assertMedicationOwnership(id, user.id);
    if (guard) return guard;

    const userAgent = request.headers.get("user-agent");
    if (archivesByDelete(userAgent)) {
      const outcome = await archiveForOlderApp({
        user,
        grantId,
        authMethod,
        id,
        ipAddress: getClientIp(request),
        leafletRegistry: resolveMedicineRegistry(actor),
        userAgent,
      });
      if (!outcome) return apiError("Medication not found", 404);
      if (!outcome.ok) {
        return apiError(outcome.message, outcome.status, outcome.meta);
      }
      await enqueueWalletRefresh(user.id);
      return apiSuccess({ deleted: true });
    }

    const existing = await findMedicationForDelete(id);
    if (!existing) {
      return apiError("Medication not found", 404);
    }

    await deleteMedication({
      userId: user.id,
      id,
      existing,
      ipAddress: getClientIp(request),
    });

    await enqueueWalletRefresh(user.id);
    return apiSuccess({ deleted: true });
  },
);
