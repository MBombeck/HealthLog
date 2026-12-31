/**
 * Where a plan counted from the last dose ("every 7 days after the last
 * one") stands once doses were skipped.
 *
 * A skip answers the open dose, and the next one is the first of the same
 * rhythm on or after the day of the skip: skipping last week's injection
 * today leaves today's due, not last week's. The rhythm keeps its weekday;
 * only a take moves it. A skip that answered nothing (the open dose was not
 * near yet) changes nothing. Neither does one that stands on
 * another plan's slot: it answered that dose, and the rolling dose of the
 * evening lost its reminder to the tablet skipped in the morning.
 *
 * With two such plans or more, each is counted from its own last dose
 * ({@link ownRollingAnchor}): the 08:00 tablet of one hid the 09:00 dose of the
 * other. Beside plans by the calendar a single one is counted from the last
 * take of the medication, whatever plan it was for.
 *
 * The position is handed on as the take that would put it there
 * (`rollingIntakeAnchorFor`), so every reader of the engine agrees.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { defaultDoseBand } from "@/lib/analytics/compliance/dose-status";
import { fieldShapeFamily } from "@/lib/medications/scheduling/cadence-family";
import {
  isOnAnotherPlan,
  isOnTimeOf,
} from "@/lib/medications/scheduling/plan-of-take";
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
  type WorkerMedicationRow,
  type WorkerScheduleRow,
} from "@/lib/medications/scheduling/worker-helpers";
import {
  advanceRollingOccurrence,
  nextOccurrenceAfter,
  occurrencesBetween,
  rollingIntakeAnchorFor,
  type CanonicalSchedule,
  type Occurrence,
  type RecurrenceContext,
} from "@/lib/medications/scheduling/recurrence";
import { ANCHOR_EPSILON_MS } from "@/lib/medications/scheduling/dose-history";
import { DOSE_WINDOW_DEFAULTS } from "@/lib/medications/scheduling/dose-window-defaults";
import { dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import { userDayKey } from "@/lib/tz/format";

const DAY_MS = 24 * 60 * 60 * 1000;
const isSameSlot = (a: Date, b: Date) =>
  Math.abs(a.getTime() - b.getTime()) <= ANCHOR_EPSILON_MS;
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
  const others = schedules.filter(
    (s) => s !== schedule && s.scheduleType !== "PRN",
  );
  const isAnotherPlans = (at: Date) =>
    others.some((other) => {
      const before = new Date(at.getTime() - ANCHOR_EPSILON_MS - 1);
      const slot = nextOccurrenceAfter(other, before, ctx);
      return slot !== null && isSameSlot(slot.at, at);
    });
  let last: Occurrence | null = null;
  let decidedBefore: number | null = null;
  let skippedBefore = Infinity;
  let steps = 0;
  const inOrder = [...skips].sort(
    (a, b) => a.scheduledFor.getTime() - b.scheduledFor.getTime(),
  );
  for (const skip of inOrder) {
    if (!open || day(skip.scheduledFor) < day(open.at) - earlyMs) continue;
    if (
      !isSameSlot(skip.scheduledFor, open.at) &&
      isAnotherPlans(skip.scheduledFor)
    ) {
      continue;
    }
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
    do {
      last = open;
      open = advanceRollingOccurrence(schedule, open, ctx);
    } while (open && day(open.at) < decidedOn && ++steps < MAX_STEPS);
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

/** What the count of one plan among several reads of a recorded dose. */
export interface PlanDose {
  scheduledFor: Date;
  takenAt: Date | null;
  skipped: boolean;
  autoMissed: boolean;
  attributionSource: "AUTO" | "USER_PIN";
  updatedAt: Date;
}

const isRolling = (plan: CanonicalSchedule) =>
  plan.rollingIntervalDays !== null &&
  plan.rollingIntervalDays > 0 &&
  plan.scheduleType !== "PRN";

/** Whether each plan counted from the last dose has a count of its own. */
export const countsPlansApart = (
  plans: readonly CanonicalSchedule[],
  oneShot: boolean,
): boolean => !oneShot && plans.filter(isRolling).length > 1;

/** How far back the doses matter: a dose missed for good is counted no more. */
function readsFrom(
  plans: readonly { rollingIntervalDays: number | null }[],
  now: Date,
): Date {
  const longest = Math.max(...plans.map((p) => p.rollingIntervalDays ?? 0));
  const { weeklyOnTimeDays, weeklyOverdueDays } = DOSE_WINDOW_DEFAULTS;
  const days = longest + weeklyOnTimeDays + weeklyOverdueDays + 2;
  return new Date(now.getTime() - days * DAY_MS);
}

/**
 * Where one of several plans counted from the last dose stands, by its own
 * takes and skips. `ctx` carries the last take of any plan, and that count
 * stays wherever the own one cannot be trusted:
 *
 *   - its dose is past the miss cutoff,
 *   - a dose on record stands on no plan's time. The person moved or changed
 *     the plan, and a taken dose may read as the other plan's,
 *   - nothing of the plan is on record yet and today's list never showed its
 *     dose. A take is all there is to go by then, and it may be this one's.
 */
export function ownRollingAnchor(input: {
  plan: CanonicalSchedule;
  plans: readonly CanonicalSchedule[];
  ctx: RecurrenceContext;
  doses: readonly PlanDose[];
  now: Date;
}): Date | null {
  const { plan, plans, ctx, now } = input;
  const lastOfAny = ctx.lastIntakeAt;
  const since = readsFrom(plans, now);
  const doses = input.doses.filter(
    (d) => (d.takenAt ?? d.scheduledFor) >= since,
  );
  const rolling = plans.filter(isRolling);
  const calendar = plans.filter(
    (p) => !isRolling(p) && p.scheduleType !== "PRN",
  );
  const isOnCalendar = (slot: Date) =>
    calendar.some(
      (p) =>
        occurrencesBetween(
          p,
          new Date(slot.getTime() - ANCHOR_EPSILON_MS),
          new Date(slot.getTime() + ANCHOR_EPSILON_MS),
          ctx,
        ).length > 0,
    );
  const isOnSomePlan = (slot: Date) =>
    rolling.some((p) => isOnTimeOf(p, slot, ctx.timeZone)) ||
    isOnCalendar(slot);
  const named = doses.filter(
    (d) => d.scheduledFor.getTime() !== d.takenAt?.getTime(),
  );
  if (!named.every((d) => isOnSomePlan(d.scheduledFor))) return lastOfAny;

  const own = doses.filter(
    (row) =>
      !isOnAnotherPlan({
        plan,
        rolling,
        row,
        userTz: ctx.timeZone,
        isOnCalendar,
      }),
  );
  const lastTake = own.reduce<Date | null>(
    (last, { takenAt, skipped }) =>
      takenAt && !skipped && (!last || takenAt > last) ? takenAt : last,
    null,
  );
  const anchor = anchorPastSkips(
    [plan],
    { ...ctx, lastIntakeAt: lastTake },
    own.filter(
      (d) =>
        d.skipped && !d.autoMissed && (!lastTake || d.scheduledFor > lastTake),
    ),
  );
  const open = nextOccurrenceAfter(
    plan,
    anchor ?? ctx.medication.startsOn ?? ctx.medication.createdAt,
    { ...ctx, lastIntakeAt: anchor },
  );
  if (!open) return anchor;
  const { overdueEnd } = defaultDoseBand(open.at, fieldShapeFamily(plan));
  if (overdueEnd < now) return lastOfAny;
  const wasShown = own.some(
    (d) => !d.takenAt && isSameSlot(d.scheduledFor, open.at),
  );
  return anchor || wasShown ? anchor : lastOfAny;
}

/** The anchor of a medication's plan. `scheduleId` tells several apart. */
export type RollingAnchorOf = (
  medicationId: string,
  scheduleId?: string,
) => Date | null;

/** The position of each medication's plan, from one read for all of them. */
export async function loadRollingAnchors(
  client: Pick<PrismaClient, "medicationIntakeEvent">,
  input: {
    userId: string;
    userTz: string;
    medications: readonly RollingAnchorMedication[];
    lastIntakeAt: (medicationId: string) => Date | null;
    now?: Date;
  },
): Promise<RollingAnchorOf> {
  const own = await loadOwnAnchors(client, input);
  const shared = await loadSharedAnchors(client, input);
  return (id, scheduleId) => {
    const key = `${id}|${scheduleId}`;
    // Null is an answer: the plan starts with its first dose.
    return own.has(key) ? own.get(key)! : shared(id);
  };
}

type AnchorInput = Parameters<typeof loadRollingAnchors>[1];

/** The anchor of each plan of a medication with several; others have none. */
async function loadOwnAnchors(
  client: Pick<PrismaClient, "medicationIntakeEvent">,
  { userId, userTz, medications, lastIntakeAt, now = new Date() }: AnchorInput,
): Promise<Map<string, Date | null>> {
  const several = medications
    .map((medication) => ({
      medication,
      plans: medication.schedules.map(buildCanonicalSchedule),
    }))
    .filter(({ medication, plans }) =>
      countsPlansApart(plans, medication.oneShot),
    );
  if (several.length === 0) return new Map();
  const doses = await client.medicationIntakeEvent.findMany({
    where: {
      userId,
      deletedAt: null,
      OR: several.map(({ medication, plans }) => {
        const since = { gte: readsFrom(plans, now) };
        return {
          medicationId: medication.id,
          OR: [{ scheduledFor: since }, { takenAt: since }],
        };
      }),
    },
    select: {
      medicationId: true,
      scheduledFor: true,
      takenAt: true,
      skipped: true,
      autoMissed: true,
      attributionSource: true,
      updatedAt: true,
    },
  });
  return new Map(
    several.flatMap(({ medication, plans }) => {
      const ctx = buildRecurrenceContext({
        medication,
        userTz,
        lastIntakeAt: lastIntakeAt(medication.id),
      });
      const recorded = doses.filter((d) => d.medicationId === medication.id);
      return plans
        .filter(isRolling)
        .map((plan): [string, Date | null] => [
          `${medication.id}|${plan.id}`,
          ownRollingAnchor({ plan, plans, ctx, doses: recorded, now }),
        ]);
    }),
  );
}

async function loadSharedAnchors(
  client: Pick<PrismaClient, "medicationIntakeEvent">,
  input: AnchorInput,
): Promise<(medicationId: string) => Date | null> {
  const { userId, userTz, lastIntakeAt } = input;
  const rolling = input.medications.filter((m) => rollingScheduleOf(m));
  if (rolling.length === 0) return lastIntakeAt;
  const skips = await client.medicationIntakeEvent.findMany({
    where: {
      userId,
      deletedAt: null,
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

/**
 * The open dose a skip answers when it names no slot of its own: past its
 * late window the dose of a plan counted from the last one stays open until
 * it is taken or skipped, so a skip recorded a week later is still about it.
 * Null when the next dose is still ahead of `instant`.
 */
export async function openRollingSlotForSkip(
  client: Pick<PrismaClient, "medicationIntakeEvent">,
  input: {
    userId: string;
    userTz: string;
    medication: RollingAnchorMedication;
    lastIntakeAt: Date | null;
    instant: Date;
    now?: Date;
  },
): Promise<Date | null> {
  const { userId, userTz, medication, instant } = input;
  const row = rollingScheduleOf(medication);
  if (!row) return null;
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
  if (justNow) return justNow.scheduledFor;
  const anchorOf = await loadRollingAnchors(client, {
    userId,
    userTz,
    medications: [medication],
    lastIntakeAt: () => input.lastIntakeAt,
  });
  const anchor = anchorOf(medication.id);
  const open = nextOccurrenceAfter(
    buildCanonicalSchedule(row),
    anchor ?? medication.startsOn ?? medication.createdAt,
    buildRecurrenceContext({ medication, userTz, lastIntakeAt: anchor }),
  );
  return open && open.at.getTime() <= instant.getTime() ? open.at : null;
}
