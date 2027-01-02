/**
 * Where a plan counted from the last dose ("every 7 days after the last
 * one") stands once doses were skipped.
 *
 * A skip answers the open dose, and the next one is the first of the same
 * rhythm on or after the day of the skip: skipping last week's injection
 * today leaves today's due, not last week's. The rhythm keeps its weekday;
 * only a take moves it. A skip that answered nothing (the open dose was not
 * near yet) changes nothing.
 *
 * The position is handed on as the take that would put it there
 * (`rollingIntakeAnchorFor`), so every reader of the engine agrees.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
  type WorkerMedicationRow,
  type WorkerScheduleRow,
} from "@/lib/medications/scheduling/worker-helpers";
import {
  advanceRollingOccurrence,
  nextOccurrenceAfter,
  rollingIntakeAnchorFor,
  type CanonicalSchedule,
  type Occurrence,
  type RecurrenceContext,
} from "@/lib/medications/scheduling/recurrence";
import { DOSE_WINDOW_DEFAULTS } from "@/lib/medications/scheduling/dose-window-defaults";
import { canonicalSchedulesFromRevision } from "@/lib/medications/scheduling/schedule-eras";
import { dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import { userDayKey } from "@/lib/tz/format";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A second tap within this time is the same skip. */
const SAME_SKIP_MS = 60 * 1000;
/** Ten years of a daily plan. */
const MAX_STEPS = 3660;

export interface RollingSkip {
  /** The slot the skip stands on, or the moment it was recorded. */
  scheduledFor: Date;
  /** The row's last write: when the person decided. */
  updatedAt: Date;
  /** Decided under another rhythm: no dose of a later day was meant. */
  isOfItsDay?: true;
}

/** A context that knows the dose its last take was recorded for. */
export interface TakeContext extends RecurrenceContext {
  lastTake?: { takenAt: Date | null; scheduledFor: Date };
}

/**
 * What a plan counts from after its last take. A daily dose due after midnight
 * and taken the evening before counted from that evening, and the next one came
 * out at the dose just taken. Such a take counts from the dose it was for.
 */
function countedFrom(plan: CanonicalSchedule, ctx: TakeContext): Date | null {
  const { lastIntakeAt, lastTake } = ctx;
  if (!lastIntakeAt || +(lastTake?.takenAt ?? 0) !== +lastIntakeAt) {
    return lastIntakeAt;
  }
  const { scheduledFor } = lastTake!;
  if (scheduledFor <= lastIntakeAt) return lastIntakeAt;
  const due = nextOccurrenceAfter(plan, lastIntakeAt, ctx);
  if (!due) return lastIntakeAt;
  // By the day: the plan may have another time since.
  const isSameDose =
    userDayKey(due.at, ctx.timeZone) <= userDayKey(scheduledFor, ctx.timeZone);
  return isSameDose ? scheduledFor : lastIntakeAt;
}

export interface RollingAnchorMedication extends WorkerMedicationRow {
  schedules: readonly WorkerScheduleRow[];
  scheduleRevisions?: ArchivedPlans | null;
}

/** A skip of one rhythm, read by a plan of another. */
export const ofItsDay = (skip: RollingSkip): RollingSkip => ({
  ...skip,
  isOfItsDay: true,
});

/** The one plan counted from the last dose, or null. Two do not share a skip. */
function soleRolling<T extends { rollingIntervalDays: number | null }>(
  schedules: readonly T[],
  oneShot: boolean,
): T | null {
  const rolling = schedules.filter(
    (s) => s.rollingIntervalDays !== null && s.rollingIntervalDays > 0,
  );
  return rolling.length === 1 && !oneShot ? rolling[0]! : null;
}

const rollingScheduleOf = (medication: RollingAnchorMedication) =>
  soleRolling(medication.schedules, medication.oneShot);

/**
 * The take that makes the first of the plan's times from `from` on the next
 * dose. A time already past that day would lie before the plan and be no slot.
 */
export function startOf(
  plan: CanonicalSchedule,
  from: Date,
  ctx: RecurrenceContext,
): Date | null {
  const { startsOn } = ctx.medication;
  if (startsOn && startsOn > from) return null;
  for (const at of [from, new Date(from.getTime() + DAY_MS)]) {
    const lastIntakeAt = rollingIntakeAnchorFor(
      plan,
      {
        scheduleId: plan.id,
        at,
        graceUntil: at,
        timeOfDay: plan.timesOfDay[0] ?? plan.windowStart,
      },
      ctx,
    );
    const first = nextOccurrenceAfter(plan, from, { ...ctx, lastIntakeAt });
    if (first && first.at >= from) return lastIntakeAt;
  }
  return null;
}

/** What a switch of the plan is read from: the archived plans, newest last. */
type ArchivedPlans = readonly {
  validUntil: Date;
  payload?: unknown;
  supersededByRevisionId?: string | null;
}[];

/**
 * Where a plan is counted from after a change of its rhythm, on the doses
 * decided before. The dose open at the change stays open. Else the plan counts
 * on from the last dose, and none is due from before the change: nobody was
 * asked for it, and the list asked for one of days ago, which no reminder
 * named. Such a dose is due at the first of the plan's times after the change.
 *
 * `ctx` carries where the plan stood, `origin` what was recorded: a rhythm set
 * wrong and put right at once counts from the last dose, not from the slip.
 */
export function anchorAtChange(
  change: {
    at: Date;
    /** The plan it was, null when that one had fixed days. */
    before: CanonicalSchedule | null;
    after: CanonicalSchedule;
  },
  ctx: TakeContext,
  skips: readonly RollingSkip[],
  origin: { take: Date | null; skips: readonly RollingSkip[] },
): Date | null {
  const { at, before, after } = change;
  const { startsOn, createdAt } = ctx.medication;
  const standing = (
    plan: CanonicalSchedule,
    take: Date | null,
    since: readonly RollingSkip[],
  ) => {
    const from = { ...ctx, lastIntakeAt: take };
    const lastIntakeAt = anchorPastSkips([plan], from, since);
    const due = nextOccurrenceAfter(
      plan,
      lastIntakeAt ?? startsOn ?? createdAt,
      { ...ctx, lastIntakeAt },
    );
    return { lastIntakeAt, due };
  };
  if (before?.rollingIntervalDays === after.rollingIntervalDays) {
    return standing(after, ctx.lastIntakeAt, skips).lastIntakeAt;
  }
  const next = standing(after, origin.take, origin.skips.map(ofItsDay));
  const open = before && standing(before, ctx.lastIntakeAt, skips).due;
  if (open && open.at < at) {
    return rollingIntakeAnchorFor(after, open, ctx) ?? next.lastIntakeAt;
  }
  return !next.due || next.due.at >= at
    ? next.lastIntakeAt
    : (startOf(after, at, ctx) ?? next.lastIntakeAt);
}

/**
 * Where the one plan of a medication stands: the last take, through every
 * change of the plan since, past the doses skipped. `ctx` carries the last take.
 */
export function rollingPosition(
  schedules: readonly CanonicalSchedule[],
  archived: ArchivedPlans | null | undefined,
  ctx: TakeContext,
  skips: readonly RollingSkip[],
): Date | null {
  const { oneShot } = ctx.medication;
  let { lastIntakeAt } = ctx;
  let left = skips;
  if (schedules.length === 1 && soleRolling(schedules, oneShot)) {
    const eras = (archived ?? [])
      .filter((era) => !era.supersededByRevisionId)
      .sort((a, b) => +a.validUntil - +b.validUntil)
      .map((era, i) => ({
        until: era.validUntil,
        plans: canonicalSchedulesFromRevision({
          id: String(i),
          payload: era.payload,
        }),
      }));
    for (const [i, { until: at, plans }] of eras.entries()) {
      const following = eras[i + 1]?.plans ?? schedules;
      const after = following.length === 1 && soleRolling(following, oneShot);
      if (!after || plans.length === 0 || (ctx.lastIntakeAt ?? 0) >= at) {
        continue;
      }
      const before = plans.length === 1 ? soleRolling(plans, oneShot) : null;
      lastIntakeAt = anchorAtChange(
        { at, before, after },
        { ...ctx, lastIntakeAt },
        left.filter((skip) => skip.updatedAt < at),
        {
          take: ctx.lastIntakeAt,
          skips: skips.filter((skip) => skip.updatedAt < at),
        },
      );
      left = left.filter((skip) => skip.updatedAt >= at);
    }
  }
  return anchorPastSkips(schedules, { ...ctx, lastIntakeAt }, left);
}

/** The rule itself, on the engine's own shapes. `take` carries the last take. */
export function anchorPastSkips(
  schedules: readonly CanonicalSchedule[],
  take: TakeContext,
  skips: readonly RollingSkip[],
): Date | null {
  const { timeZone, medication } = take;
  const schedule = soleRolling(schedules, medication.oneShot);
  if (!schedule) return take.lastIntakeAt;
  const lastIntakeAt = countedFrom(schedule, take);
  if (skips.length === 0) return lastIntakeAt;
  const ctx = { ...take, lastIntakeAt };
  const day = (at: Date) =>
    dayKeyAsUtcMidnight(userDayKey(at, timeZone)).getTime();

  let open: Occurrence | null = nextOccurrenceAfter(
    schedule,
    lastIntakeAt ?? medication.startsOn ?? medication.createdAt,
    ctx,
  );
  if (!open) return lastIntakeAt;
  const earlyMs =
    schedule.rollingIntervalDays! >= 2
      ? DOSE_WINDOW_DEFAULTS.weeklyOnTimeDays * DAY_MS
      : 0;
  let last: Occurrence | null = null;
  let decidedBefore: number | null = null;
  let skippedBefore = Infinity;
  let steps = 0;
  const inOrder = [...skips].sort(
    (a, b) => a.scheduledFor.getTime() - b.scheduledFor.getTime(),
  );
  for (const skip of inOrder) {
    const early = skip.isOfItsDay ? 0 : earlyMs;
    if (!open || day(skip.scheduledFor) < day(open.at) - early) continue;
    const decidedOn = Math.max(day(skip.scheduledFor), day(skip.updatedAt));
    // The same decision once more, from a second phone or a retry, on no slot
    // of its own: it must not answer the dose after the one skipped, unless
    // that one came due since.
    const named =
      Math.abs(skip.scheduledFor.getTime() - open.at.getTime()) <= SAME_SKIP_MS;
    const dueSince = skippedBefore < +open.at && open.at <= skip.scheduledFor;
    if (!named && !dueSince && decidedOn === decidedBefore) continue;
    decidedBefore = decidedOn;
    skippedBefore = +skip.scheduledFor;
    // A plan changed since then can have a dose of its own on the one skipped.
    // Skipped on its slot, it is the dose of that day, whatever its time now.
    const isOnSlot =
      Math.abs(+skip.updatedAt - +skip.scheduledFor) > SAME_SKIP_MS;
    const isPast: (next: Occurrence) => boolean = ({ at }) =>
      day(at) < decidedOn ||
      (isOnSlot && day(at) === day(skip.scheduledFor)) ||
      Math.abs(at.getTime() - skip.scheduledFor.getTime()) <= SAME_SKIP_MS;
    do {
      last = open;
      open = advanceRollingOccurrence(schedule, open, ctx);
    } while (open && isPast(open) && ++steps < MAX_STEPS);
  }
  if (!last) return lastIntakeAt;
  // The course ends before another dose: counted from the last one, the
  // engine finds none.
  if (!open) return last.at;
  return rollingIntakeAnchorFor(schedule, open, ctx) ?? lastIntakeAt;
}

export function rollingAnchorPastSkips(input: {
  medication: RollingAnchorMedication;
  userTz: string;
  lastIntakeAt: Date | null;
  lastTake?: TakeContext["lastTake"];
  skips: readonly RollingSkip[];
}): Date | null {
  const { medication, userTz, lastIntakeAt, lastTake, skips } = input;
  return rollingPosition(
    medication.schedules.map(buildCanonicalSchedule),
    medication.scheduleRevisions,
    {
      ...buildRecurrenceContext({ medication, userTz, lastIntakeAt }),
      lastTake,
    },
    skips,
  );
}

/** The position of each medication's plan, from one read for all of them. */
export async function loadRollingAnchors(
  client: Pick<PrismaClient, "medicationIntakeEvent">,
  input: {
    userId: string;
    userTz: string;
    medications: readonly RollingAnchorMedication[];
    lastIntakeAt: (medicationId: string) => Date | null;
    /** An intake row to read as if it were not there. */
    without?: readonly string[];
  },
): Promise<(medicationId: string) => Date | null> {
  const { userId, userTz, lastIntakeAt } = input;
  const rolling = input.medications.filter((m) => rollingScheduleOf(m));
  if (rolling.length === 0) return lastIntakeAt;
  const rows = await client.medicationIntakeEvent.findMany({
    where: {
      userId,
      deletedAt: null,
      ...(input.without && { id: { notIn: [...input.without] } }),
      OR: rolling.flatMap((m) => {
        const last = lastIntakeAt(m.id);
        return [
          {
            medicationId: m.id,
            // Also with a time on it (an edit that sent only the time): it
            // reads as skipped everywhere else.
            skipped: true,
            autoMissed: false,
            ...(last && { scheduledFor: { gt: last } }),
          },
          // The dose the last take was for, when that one was still ahead.
          ...(last
            ? [
                {
                  medicationId: m.id,
                  skipped: false,
                  takenAt: last,
                  scheduledFor: { gt: last },
                },
              ]
            : []),
        ];
      }),
    },
    select: {
      medicationId: true,
      scheduledFor: true,
      updatedAt: true,
      skipped: true,
      takenAt: true,
    },
  });
  const anchors = new Map(
    rolling.map((medication) => {
      const own = rows.filter((r) => r.medicationId === medication.id);
      return [
        medication.id,
        rollingAnchorPastSkips({
          medication,
          userTz,
          lastIntakeAt: lastIntakeAt(medication.id),
          lastTake: own.find((r) => !r.skipped),
          skips: own.filter((r) => r.skipped),
        }),
      ];
    }),
  );
  return (id) => (anchors.has(id) ? anchors.get(id)! : lastIntakeAt(id));
}

/** The open dose of each plan counted from the last one. */
export function openDoseOfEachPlan(
  medication: RollingAnchorMedication,
  userTz: string,
  anchorOf: (scheduleId: string) => Date | null,
): { id: string; at: Date; days: number; since: Date | null }[] {
  return medication.schedules.flatMap((row) => {
    if (!row.rollingIntervalDays) return [];
    const lastIntakeAt = anchorOf(row.id);
    const open = nextOccurrenceAfter(
      buildCanonicalSchedule(row),
      lastIntakeAt ?? medication.startsOn ?? medication.createdAt,
      buildRecurrenceContext({
        medication: { ...medication, rollingPlans: undefined },
        userTz,
        lastIntakeAt,
      }),
    );
    return open
      ? [
          {
            id: row.id,
            at: open.at,
            days: row.rollingIntervalDays,
            since: lastIntakeAt,
          },
        ]
      : [];
  });
}

/**
 * The open dose a skip answers when it names no slot of its own: past its
 * late window the dose of a plan counted from the last one stays open until
 * it is taken or skipped, so a skip recorded a week later is still about it.
 * None when the next dose is still ahead of `instant`; the caller has to be
 * able to tell which one is meant, so all of them are named.
 */
export async function openRollingSlotsForSkip(
  client: Pick<PrismaClient, "medicationIntakeEvent">,
  input: {
    userId: string;
    userTz: string;
    medication: RollingAnchorMedication;
    lastIntakeAt: Date | null;
    instant: Date;
    now?: Date;
  },
): Promise<Date[]> {
  const { userId, userTz, medication, instant } = input;
  const { rollingPlans } = medication;
  if (!rollingPlans && !rollingScheduleOf(medication)) return [];
  const anchorOf = rollingPlans
    ? (id: string) => rollingPlans.get(id)?.anchor ?? null
    : await loadRollingAnchors(client, {
        userId,
        userTz,
        medications: [medication],
        lastIntakeAt: () => input.lastIntakeAt,
      }).then((of) => () => of(medication.id));
  const open = openDoseOfEachPlan(medication, userTz, anchorOf)
    .map((dose) => dose.at)
    .filter((at) => at <= instant);
  // Two dates skipped one right after the other are two skips, not one sent
  // twice: the second names the dose that is open now.
  if (open.some((at) => +at === +instant)) return [instant];
  const now = input.now ?? new Date();
  const justNow = await client.medicationIntakeEvent.findFirst({
    where: {
      userId,
      medicationId: medication.id,
      deletedAt: null,
      skipped: true,
      scheduledFor: { lte: instant },
      updatedAt: { gt: new Date(now.getTime() - SAME_SKIP_MS) },
    },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    select: { scheduledFor: true },
  });
  if (justNow) return [justNow.scheduledFor];
  return open;
}

/**
 * What the one plan of a medication counts from: its last take, or the dose
 * skipped since. A skip answers its dose, and the one open is the one after.
 */
export async function anchorPastSkipsOf(
  loaded: {
    medication: RollingAnchorMedication & { rollingPlans?: unknown };
    lastIntakeAt: Date | null;
  },
  { userId, userTz }: { userId: string; userTz: string },
  client: Pick<PrismaClient, "medicationIntakeEvent">,
): Promise<Date | null> {
  const { medication, lastIntakeAt } = loaded;
  if (medication.rollingPlans) return lastIntakeAt;
  const anchorOf = await loadRollingAnchors(client, {
    userId,
    userTz,
    medications: [medication],
    lastIntakeAt: () => lastIntakeAt,
  });
  return anchorOf(medication.id);
}
