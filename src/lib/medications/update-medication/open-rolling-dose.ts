/**
 * The dose a plan counted from the last one stands at when it goes over to
 * fixed days: the one still open, or the one skipped today. Left behind it was
 * asked for beside the new plan's dose of the same day, twice the tablet.
 *
 * A dose that was taken is moved by `plan-handover.ts`.
 */
import type { Prisma } from "@/generated/prisma/client";
import type { PlannedDose } from "@/lib/medications/scheduling/planned-doses";
import {
  nextOccurrenceAfter,
  type CanonicalSchedule,
} from "@/lib/medications/scheduling/recurrence";
import { loadRollingAnchors } from "@/lib/medications/scheduling/rolling-anchor";
import { isOnOwnTime } from "@/lib/medications/scheduling/rows-before-change";
import type { loadAttributeMedication } from "@/lib/medications/scheduling/slot-upsert";
import { buildRecurrenceContext } from "@/lib/medications/scheduling/worker-helpers";
import { getUserTodayBounds } from "@/lib/tz/local-day";

export interface RollingDose {
  slot: Date;
  /** The skip that answers it from a minute of its own. */
  skipId?: string;
}

type Loaded = NonNullable<Awaited<ReturnType<typeof loadAttributeMedication>>>;

export async function rollingDosesAt(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    medicationId: string;
    userTz: string;
    now: Date;
    loaded: Loaded;
    before: readonly CanonicalSchedule[];
    doses: readonly PlannedDose[];
  },
): Promise<Map<string, RollingDose>> {
  const out = new Map<string, RollingDose>();
  if (input.doses.length === 0) return out;
  const { userId, medicationId, userTz, now } = input;
  const { medication, lastIntakeAt } = input.loaded;
  const { start, end } = getUserTodayBounds(now, userTz);
  const anchorOf = await loadRollingAnchors(tx, {
    userId,
    userTz,
    medications: [medication],
    lastIntakeAt: () => lastIntakeAt,
  });
  const skips = await tx.medicationIntakeEvent.findMany({
    where: {
      userId,
      medicationId,
      deletedAt: null,
      skipped: true,
      autoMissed: false,
      scheduledFor: { gte: start, lte: end },
    },
    orderBy: [{ scheduledFor: "desc" }, { id: "desc" }],
  });
  const dueAfter = (plan: CanonicalSchedule, anchor: Date | null) =>
    nextOccurrenceAfter(
      plan,
      anchor ?? medication.startsOn ?? medication.createdAt,
      buildRecurrenceContext({
        medication: { ...medication, rollingPlans: undefined },
        userTz,
        lastIntakeAt: anchor,
      }),
    )?.at;
  for (const dose of input.doses) {
    const plan = input.before.find((s) => s.id === dose.scheduleId)!;
    const own = medication.rollingPlans?.get(plan.id);
    const skip = skips.find(
      (row) =>
        !own || own.skipped?.some((at) => +at === +row.scheduledFor) === true,
    );
    if (!skip) {
      const slot = dueAfter(plan, own ? own.anchor : anchorOf(medicationId));
      if (slot) out.set(plan.id, { slot });
    } else if (!isOnOwnTime(skip)) {
      out.set(plan.id, { slot: skip.scheduledFor });
    } else {
      const slot = dueAfter(
        plan,
        own ? (own.takes.at(-1) ?? null) : lastIntakeAt,
      );
      if (slot && slot >= start && slot <= end) {
        out.set(plan.id, { slot, skipId: skip.id });
      }
    }
  }
  return out;
}
