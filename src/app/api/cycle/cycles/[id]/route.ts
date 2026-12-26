/**
 * `DELETE /api/cycle/cycles/{id}` — soft-delete a cycle
 * (ios-contract §2.F): set `deletedAt` + bump `syncVersion`, emit a
 * tombstone on the next sync page. 204. Idempotent. Owner-scoped + gated.
 * With `Prefer: return=representation` (v1.43, RFC 7240) the answer is 200
 * with what the delete changed — the removed cycle and the starts it gave
 * back — so a client can say "the start on 17 Sep is back".
 *
 * The delete also hands the span back to the preceding cycle. Opening a cycle
 * closes the one before it, so removing it without re-deriving that boundary
 * left the previous cycle standing as a closed torso with an end date taken
 * from a cycle that no longer exists — and a record whose last cycle is closed
 * has no open cycle to forecast from.
 */
import { NextRequest } from "next/server";

import { prisma } from "@/lib/db";
import { invalidateUserHealthContext } from "@/lib/cache/invalidate";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import { overwriteDetails } from "@/lib/sharing/audit-details";
import { apiError, getClientIp } from "@/lib/api-response";
import { cycleDeleteOutcome } from "@/lib/cycle/delete-outcome";
import { requireCycleEnabled } from "@/lib/cycle/gate";
import { removeCycleStartedOn } from "@/lib/cycle/cycle-boundaries";
import { withUserRowLock } from "@/lib/user-row-lock";

type RouteParams = { params: Promise<{ id: string }> };

export const DELETE = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    // v1.37.0 — MANAGE. Soft, audited, and it emits a sync tombstone, so the
    // cycle is reconstructable from its own row. The whole-domain eraser
    // (`DELETE /api/cycle/all`) stays the owner's at every level.
    const { user } = await requireRecordAuth("manage", "cycle");

    const gate = await requireCycleEnabled(user.id, user.gender);
    if (!gate.enabled) return gate.response;

    const { id } = await params;

    const existing = await prisma.menstrualCycle.findUnique({
      where: { id },
      select: { id: true, userId: true, startDate: true, deletedAt: true },
    });
    if (!existing || existing.userId !== user.id) {
      return apiError("Cycle not found", 404);
    }
    // Already a tombstone: the delete is done, and nothing is left to move.
    if (existing.deletedAt !== null) {
      return cycleDeleteOutcome(request, null, []);
    }

    // Tombstone + re-anchor as one unit: a neighbour re-derived against a
    // half-applied delete would read the row being removed as still live.
    // The shared removal also gives back a start this one folded in and
    // hands the removed cycle's days back. `null` is a concurrent delete that
    // tombstoned the row first: nothing left to move.
    const removed = await withUserRowLock(user.id, (db) =>
      removeCycleStartedOn(db, user.id, existing.startDate),
    );
    const reanchored = removed?.reanchored ?? null;

    await auditLog("cycle.cycle.delete", {
      userId: user.id,
      ipAddress: getClientIp(request),
      // The tombstone carries the deleted cycle's own columns, so the only
      // unrecoverable part of this write is what it moved on the NEIGHBOUR.
      details: {
        cycleId: id,
        startDate: existing.startDate,
        ...(removed && removed.restoredCycleIds.length > 0
          ? { restoredCycleIds: removed.restoredCycleIds }
          : {}),
        ...(reanchored
          ? {
              reanchoredCycleId: reanchored.cycleId,
              ...overwriteDetails({
                before: {
                  endDate: reanchored.endDateBefore,
                  lengthDays: reanchored.lengthDaysBefore,
                },
                after: {
                  endDate: reanchored.endDateAfter,
                  lengthDays: reanchored.lengthDaysAfter,
                },
              }),
            }
          : {}),
      },
    });

    // A removed cycle changes the cycle context the cached analytics /
    // snapshot / digest cells carry — evict the analytics bucket.
    invalidateUserHealthContext(user.id);

    annotate({
      action: {
        name: "cycle.cycle.delete",
        entity_type: "menstrual_cycle",
        entity_id: id,
      },
      meta: { reanchored_prior: reanchored !== null },
    });

    return cycleDeleteOutcome(
      request,
      removed?.cycleId ?? null,
      removed?.restored ?? [],
    );
  },
);
