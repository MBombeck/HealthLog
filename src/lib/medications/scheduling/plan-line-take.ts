/**
 * What is known about the plan of a take that stands on no slot of its own
 * (`plan-line.ts`): the open dose of a plan counted from the last one, or that
 * no plan asked for it. Decides nothing; the binding is made by then.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import type { AttributeIntakeMedication } from "@/lib/medications/scheduling/attribute-intake";
import {
  forgetSharedMinutes,
  lineOf,
  noteOutsidePlan,
  notePlannedDose,
} from "@/lib/medications/scheduling/plan-line";
import {
  loadRollingAnchors,
  openDoseOfEachPlan,
} from "@/lib/medications/scheduling/rolling-anchor";
import {
  segmentRangeIntoEras,
  type ScheduleRevisionLike,
} from "@/lib/medications/scheduling/schedule-eras";
import {
  buildCanonicalSchedule,
  type WorkerScheduleRow,
} from "@/lib/medications/scheduling/worker-helpers";

const DAY_MS = 24 * 60 * 60 * 1000;

interface PlansOverTime {
  schedules: readonly WorkerScheduleRow[];
  scheduleRevisions?: ScheduleRevisionLike[];
  oneShot: boolean;
}

const erasAt = (at: Date, plans: PlansOverTime) =>
  segmentRangeIntoEras(
    { from: at, to: at },
    plans.scheduleRevisions ?? [],
    plans.schedules.map(buildCanonicalSchedule),
    { oneShot: plans.oneShot },
  );

/** Note a take at a time when the medication had no plan, or only as needed. */
export function noteIfOutsidePlan(takenAt: Date, plans: PlansOverTime): void {
  const isPlanned = erasAt(takenAt, plans).some((era) =>
    era.schedules.some((schedule) => schedule.scheduleType !== "PRN"),
  );
  if (!isPlanned) noteOutsidePlan(takenAt);
}

/**
 * Note the plan of a take the bands have placed. On a slot it is the slot's,
 * unless another plan has a dose at that minute. On none: a medication whose one
 * plan counts from the last dose takes it as its open dose, and stores it at
 * the minute taken: the planned instant is known only here. Left empty where
 * the plan was another one then, or the open dose is half a rhythm away.
 */
export async function notePlanOfTake(
  client: Pick<PrismaClient, "medicationIntakeEvent">,
  input: {
    userId: string;
    userTz: string;
    takenAt: Date;
    medication: AttributeIntakeMedication;
    /** The takes up to this one, oldest first. */
    intakeInstants: readonly Date[] | undefined;
    /** The slot the bands put the take on, or null. */
    slot: Date | null;
  },
): Promise<void> {
  const { userId, userTz, takenAt, medication, slot } = input;
  if (slot) {
    // The bands do not hold the open dose of a plan counted from the last one.
    const { rollingPlans } = medication;
    if (!rollingPlans) return;
    const open = openDoseOfEachPlan(
      medication,
      userTz,
      (id) => rollingPlans.get(id)?.anchor ?? null,
    );
    forgetSharedMinutes([slot, ...open.map(({ at }) => at)]);
    return;
  }
  noteIfOutsidePlan(takenAt, medication);
  const [schedule, ...others] = medication.schedules;
  const days = schedule?.rollingIntervalDays;
  if (!days || others.length > 0 || medication.oneShot) return;
  if (!erasAt(takenAt, medication).every((era) => era.live)) return;
  const alone = { ...medication, rollingPlans: undefined };
  const anchorOf = await loadRollingAnchors(client, {
    userId,
    userTz,
    medications: [alone],
    lastIntakeAt: () => input.intakeInstants?.at(-1) ?? null,
  });
  const [open] = openDoseOfEachPlan(alone, userTz, () =>
    anchorOf(medication.id),
  );
  if (open && open.at.getTime() - takenAt.getTime() <= (days * DAY_MS) / 2) {
    notePlannedDose(takenAt, lineOf(schedule), userTz, open.at);
  }
}
