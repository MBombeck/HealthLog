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
}

export interface RollingAnchorMedication extends WorkerMedicationRow {
  schedules: readonly WorkerScheduleRow[];
  scheduleRevisions?: ArchivedPlans | null;
}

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
 * Where the one plan is counted from after it went over from fixed days to the
 * last dose. The doses of before count, but none is due from before the change:
 * the plan did not have it, and the list asked for one of days ago. Such a dose
 * is due at the first of the plan's times after the change.
 */
export function anchorSinceSwitch(
  schedules: readonly CanonicalSchedule[],
  archived: ArchivedPlans | null | undefined,
  ctx: RecurrenceContext,
): Date | null {
  const { lastIntakeAt, medication } = ctx;
  const plan = soleRolling(schedules, medication.oneShot);
  const before = (archived ?? [])
    .filter((era) => !era.supersededByRevisionId)
    .reduce<ArchivedPlans[number] | null>(
      (last, era) => (last && last.validUntil > era.validUntil ? last : era),
      null,
    );
  if (!plan || schedules.length > 1 || !Array.isArray(before?.payload)) {
    return lastIntakeAt;
  }
  const plans = before.payload as { rollingIntervalDays?: number | null }[];
  if (plans.length === 0 || plans.some((p) => p.rollingIntervalDays)) {
    return lastIntakeAt;
  }
  const due = nextOccurrenceAfter(
    plan,
    lastIntakeAt ?? medication.startsOn ?? medication.createdAt,
    ctx,
  );
  return !due || due.at >= before.validUntil
    ? lastIntakeAt
    : (startOf(plan, before.validUntil, ctx) ?? lastIntakeAt);
}

/** The rule itself, on the engine's own shapes. `ctx` carries the last take. */
export function anchorPastSkips(
  schedules: readonly CanonicalSchedule[],
  ctx: RecurrenceContext,
  skips: readonly RollingSkip[],
): Date | null {
  const { lastIntakeAt, timeZone, medication } = ctx;
  const schedule = soleRolling(schedules, medication.oneShot);
  if (!schedule || skips.length === 0) return lastIntakeAt;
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
    if (!open || day(skip.scheduledFor) < day(open.at) - earlyMs) continue;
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
    const isPast: (next: Occurrence) => boolean = ({ at }) =>
      day(at) < decidedOn ||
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
  skips: readonly RollingSkip[];
}): Date | null {
  const { medication, userTz, lastIntakeAt, skips } = input;
  return anchorPastSkips(
    medication.schedules.map(buildCanonicalSchedule),
    buildRecurrenceContext({ medication, userTz, lastIntakeAt }),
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
  const { userId, userTz } = input;
  const rolling = input.medications.filter((m) => rollingScheduleOf(m));
  const since = new Map(
    rolling.map((m) => [
      m.id,
      anchorSinceSwitch(
        m.schedules.map(buildCanonicalSchedule),
        m.scheduleRevisions,
        buildRecurrenceContext({
          medication: m,
          userTz,
          lastIntakeAt: input.lastIntakeAt(m.id),
        }),
      ),
    ]),
  );
  const lastIntakeAt = (id: string) =>
    since.has(id) ? since.get(id)! : input.lastIntakeAt(id);
  if (rolling.length === 0) return lastIntakeAt;
  const skips = await client.medicationIntakeEvent.findMany({
    where: {
      userId,
      deletedAt: null,
      ...(input.without && { id: { notIn: [...input.without] } }),
      // Also with a time on it (an edit that sent only the time): it reads as
      // skipped everywhere else.
      skipped: true,
      autoMissed: false,
      OR: rolling.map((m) => {
        const last = lastIntakeAt(m.id);
        return {
          medicationId: m.id,
          ...(last && { scheduledFor: { gt: last } }),
        };
      }),
    },
    select: { medicationId: true, scheduledFor: true, updatedAt: true },
  });
  const anchors = new Map(
    rolling.map((medication) => [
      medication.id,
      rollingAnchorPastSkips({
        medication,
        userTz,
        lastIntakeAt: lastIntakeAt(medication.id),
        skips: skips.filter((s) => s.medicationId === medication.id),
      }),
    ]),
  );
  return (id) => (anchors.has(id) ? anchors.get(id)! : lastIntakeAt(id));
}

/** The open dose of each plan counted from the last one. */
export function openDoseOfEachPlan(
  medication: RollingAnchorMedication,
  userTz: string,
  anchorOf: (scheduleId: string) => Date | null,
): { at: Date; days: number; since: Date | null }[] {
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
      ? [{ at: open.at, days: row.rollingIntervalDays, since: lastIntakeAt }]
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
  const anchorOf = rollingPlans
    ? (id: string) => rollingPlans.get(id)?.anchor ?? null
    : await loadRollingAnchors(client, {
        userId,
        userTz,
        medications: [medication],
        lastIntakeAt: () => input.lastIntakeAt,
      }).then((of) => () => of(medication.id));
  return openDoseOfEachPlan(medication, userTz, anchorOf)
    .map((dose) => dose.at)
    .filter((at) => at <= instant);
}
