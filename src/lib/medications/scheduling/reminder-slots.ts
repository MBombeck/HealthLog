/**
 * The doses the reminders speak about, on the dose windows every other
 * surface reads.
 *
 * Each slot carries the three instants of its band (`doseInstantsOfBand`):
 * when the dose is due, since when it is overdue, after when it is missed.
 * A reminder may say "overdue" or "missed" only when the dose is.
 *
 * Which of them are still open is the dose ledger's answer
 * ({@link openOnLedger}), the one the list, the card and Today give. Decided
 * here a second time it differed: a dose from another app's list silenced the
 * reminder of a dose the list still asked for.
 *
 * What stays the reminder's own is when it speaks: `announceFrom` and
 * `announceUntil` span the reminders that announce the dose, at its time and
 * not when a day-wide window opens the day before.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import {
  DOSE_LEDGER_MEDICATION_INCLUDE,
  loadDoseLedger,
  type DoseLedgerMedication,
} from "@/lib/medications/dose-state/ledger";
import {
  doseInstantsOfBand,
  openDoseStateAt,
} from "@/lib/medications/dose-state/resolve";
import {
  forgetSharedMinutes,
  notePlannedDose,
} from "@/lib/medications/scheduling/plan-line";
import type { SlotBand } from "@/lib/medications/scheduling/attribution";
import { buildBandsForMedication } from "@/lib/medications/scheduling/band-minter";
import { fieldShapeFamily } from "@/lib/medications/scheduling/cadence-family";
import { effectiveGraceMinutes } from "@/lib/medications/scheduling/grace";
import {
  isBeforeLiveEra,
  predatesMedication,
} from "@/lib/medications/scheduling/live-era";
import { OVERDUE_LOOKBACK_MS } from "@/lib/medications/scheduling/next-due";
import { pauseTookSlot } from "@/lib/medications/scheduling/pause-eras";
import {
  clockAt,
  plannedDosesOf,
} from "@/lib/medications/scheduling/planned-doses";
import {
  advanceRollingOccurrence,
  type CanonicalSchedule,
  type Occurrence,
  type RecurrenceContext,
} from "@/lib/medications/scheduling/recurrence";
import { mixesRollingPlans } from "@/lib/medications/scheduling/rolling-plans";
import {
  erasOfPlan,
  type ScheduleRevisionLike,
} from "@/lib/medications/scheduling/schedule-eras";
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
  type WorkerMedicationRow,
  type WorkerScheduleRow,
} from "@/lib/medications/scheduling/worker-helpers";
import {
  slotsHeldBySnooze,
  slotsPutOffBySnooze,
  snoozeAnchor,
} from "@/lib/medications/snooze-scope";
import { getUserTodayBounds } from "@/lib/tz/local-day";

const MINUTE_MS = 60_000;
export const DAY_MS = 24 * 60 * MINUTE_MS;

/**
 * How far back a tick looks: the widest band tail, and the day a missed
 * reminder may still go out after it ({@link ReminderSlot.missedFrom}).
 */
export const REMINDER_LOOKBACK_MS = OVERDUE_LOOKBACK_MS + DAY_MS;

export interface ReminderSlot {
  scheduleId: string;
  /** The schedule's "HH:mm" this slot stands for. */
  timeOfDay: string;
  /** The scheduled time of the dose. */
  slotInstant: Date;
  dueAt: Date;
  overdueSince: Date;
  missedAfter: Date;
  /** The reminders announcing the dose start here ... */
  announceFrom: Date;
  /** ... and count down to here, never past the on-time window. */
  announceUntil: Date;
  /** No overdue reminder before this, the reminder duration's own end. */
  overdueFrom: Date;
  /** No missed reminder before this. */
  missedFrom: Date;
  /** False for a dose whose time had passed when the medication was added. */
  owed: boolean;
  /**
   * For a dose counted from the last one, open a whole rhythm after it was due:
   * the plan's latest time since. The reminder comes once at each.
   */
  repeatAt?: Date;
}

/** The key one slot of one schedule row is answered under. */
export function reminderSlotKey(slot: {
  scheduleId: string;
  slotInstant: Date;
}): string {
  return `${slot.scheduleId}|${slot.slotInstant.getTime()}`;
}

function reminderSlotOf(
  band: SlotBand,
  schedule: WorkerScheduleRow,
  opts: {
    ownWindow: boolean;
    oneShot: boolean;
    owed: boolean;
    repeatAt: Date | null;
  },
): ReminderSlot {
  const { dueAt, overdueSince, missedAfter } = doseInstantsOfBand(band);
  const at = band.at.getTime();
  // Zero reads as unset, as it always has here.
  const configured = schedule.reminderGraceMinutes || null;
  const durationEnd =
    at +
    effectiveGraceMinutes({ reminderGraceMinutes: configured }) * MINUTE_MS;
  return {
    scheduleId: schedule.id,
    timeOfDay: band.timeOfDay,
    slotInstant: band.at,
    dueAt,
    overdueSince,
    missedAfter,
    // A window the person set for this time of day is the reminder's too.
    announceFrom: opts.ownWindow ? dueAt : band.at,
    announceUntil: opts.ownWindow
      ? overdueSince
      : new Date(Math.min(durationEnd, overdueSince.getTime())),
    overdueFrom:
      opts.ownWindow || configured === null
        ? overdueSince
        : new Date(Math.max(durationEnd, overdueSince.getTime())),
    // A single dose's day ends at midnight; its last word waits for the
    // dose's time of day.
    missedFrom: opts.oneShot
      ? new Date(Math.max(missedAfter.getTime(), at + DAY_MS))
      : missedAfter,
    owed: opts.owed,
    ...(opts.repeatAt && { repeatAt: opts.repeatAt }),
  };
}

/** What the reminder reads of a medication row. */
export type ReminderMedicationRow = WorkerMedicationRow & {
  userId: string;
  schedules: WorkerScheduleRow[];
  scheduleRevisions?:
    | readonly Pick<
        ScheduleRevisionLike,
        "validUntil" | "payload" | "supersededByRevisionId"
      >[]
    | null;
  pauseEras: readonly { pausedAt: Date; resumedAt: Date | null }[];
  updatedAt: Date;
  snoozedUntil: Date | null;
  snooze?: { snoozedAt: Date } | null;
};

export interface ReminderSlots {
  /** The slots a tick may speak about now, in time order. */
  remindable: ReminderSlot[];
  /** The slots a take or a skip already answers ({@link reminderSlotKey}). */
  answered: Set<string>;
  /** The slot instants a running snooze keeps quiet. */
  held: Set<number>;
  /** The slot instants the last snooze put off, to remind again. */
  putOff: Set<number>;
  /**
   * When that snooze was set. Only its own record dates it: the medication's
   * `updatedAt` moves with every write to the row and would bring the
   * reminder back for no reason.
   */
  snoozedAt: Date | null;
}

/**
 * Fixed plans due at the same minute are one dose (`expected-ledger.ts`), so
 * they send one reminder, over the span of their windows.
 */
function onePerMinute(slots: readonly ReminderSlot[]): ReminderSlot[] {
  const kept = new Map<number, ReminderSlot>();
  const span = (of: typeof Math.min, a: Date, b: Date) =>
    new Date(of(a.getTime(), b.getTime()));
  for (const slot of slots) {
    const at = slot.slotInstant.getTime();
    const first = kept.get(at);
    kept.set(
      at,
      !first
        ? slot
        : {
            ...first,
            dueAt: span(Math.min, first.dueAt, slot.dueAt),
            overdueSince: span(Math.max, first.overdueSince, slot.overdueSince),
            missedAfter: span(Math.max, first.missedAfter, slot.missedAfter),
            announceFrom: span(Math.min, first.announceFrom, slot.announceFrom),
            announceUntil: span(
              Math.max,
              first.announceUntil,
              slot.announceUntil,
            ),
            overdueFrom: span(Math.max, first.overdueFrom, slot.overdueFrom),
            missedFrom: span(Math.max, first.missedFrom, slot.missedFrom),
          },
    );
  }
  return [...kept.values()];
}

interface OpenOnLedger {
  /** When each open dose is missed: a moved one stays open for longer. */
  missedAfter: ReadonlyMap<string, Date>;
  /** {@link reminderSlotKey} of every open dose. */
  keys: ReadonlySet<string>;
  /** When an open dose is due, whichever plan it is filed under. */
  instants: ReadonlySet<number>;
  /** The open doses of the plans counted from the last one. */
  rolling: readonly SlotBand[];
  /** Those open since before a plan change, with the plan they went over to. */
  ofPlanBefore: readonly { band: SlotBand; scheduleId: string; time: string }[];
}

/**
 * The open doses of the dose ledger, which the list, the card and Today name.
 * A dose counted from the last one is taken from here alone: nothing takes its
 * place until it is answered, however long ago it was due.
 */
async function openOnLedger(
  prisma: PrismaClient,
  { id, userId }: { id: string; userId: string },
  window: { userTz: string; from: Date; to: Date; now: Date },
): Promise<OpenOnLedger> {
  const medication = await prisma.medication.findFirst({
    where: { id, userId },
    include: DOSE_LEDGER_MEDICATION_INCLUDE,
  });
  if (!medication) {
    return {
      missedAfter: new Map(),
      keys: new Set(),
      instants: new Set(),
      rolling: [],
      ofPlanBefore: [],
    };
  }
  const ledger = await loadDoseLedger({ medication, userId, ...window });
  const onRows = ledger.rows.flatMap(({ kind, status, band }) =>
    kind === "slot" && band && ["upcoming", "missed"].includes(status)
      ? [band]
      : [],
  );
  const keyOf = (band: SlotBand) =>
    reminderSlotKey({
      scheduleId: band.scheduleId ?? "",
      slotInstant: band.at,
    });
  // Each once, with the window it had: a dose past it carries a moved one.
  const withOwnWindow = new Map(
    [...onRows, ...ledger.openRollingBands].map((band) => [keyOf(band), band]),
  );
  // Half a rhythm late it is on a row, also with its window still open: a daily
  // dose of six in the evening, the last one taken early in the morning before.
  const counted = new Set(
    medication.schedules.flatMap((s) => (s.rollingIntervalDays ? [s.id] : [])),
  );
  const lateOnRow = onRows.filter(
    (band) =>
      counted.has(band.scheduleId ?? "") &&
      band.at <= window.now &&
      window.now <= band.overdueEnd,
  );
  const rolling = new Map(
    [
      ...lateOnRow,
      ...ledger.stillOpenRollingBands,
      ...ledger.openRollingBands,
    ].map((band) => [keyOf(band), withOwnWindow.get(keyOf(band)) ?? band]),
  );
  const open = [...withOwnWindow.values(), ...rolling.values()];
  return {
    missedAfter: new Map(
      [...withOwnWindow].map(([key, band]) => [key, band.overdueEnd]),
    ),
    keys: new Set([...withOwnWindow.keys(), ...rolling.keys()]),
    instants: new Set(open.map((band) => band.at.getTime())),
    rolling: [...rolling.values()],
    ofPlanBefore: openOfPlanBefore(medication, onRows, window.userTz),
  };
}

/**
 * The doses of fixed days still open from before the plan was changed. The list
 * shows them, so they are reminded, as doses of the plan they went over to.
 */
function openOfPlanBefore(
  medication: DoseLedgerMedication,
  open: readonly SlotBand[],
  timeZone: string,
): OpenOnLedger["ofPlanBefore"] {
  const revisions = medication.scheduleRevisions ?? [];
  if (revisions.length === 0) return [];
  // One missed before the change had its last word then.
  const changedAt = Math.max(...revisions.map((r) => +r.validUntil));
  const live = medication.schedules.map(buildCanonicalSchedule);
  const doses = plannedDosesOf(
    erasOfPlan(revisions, live, { oneShot: medication.oneShot }),
  ).flat();
  return open.flatMap((band) => {
    if (+band.overdueEnd <= changedAt) return [];
    const clock = clockAt(band.at, timeZone);
    let dose = doses.find(
      (d) => d.scheduleId === band.scheduleId && d.clock === clock,
    );
    if (!dose?.next) return [];
    while (dose.next) dose = dose.next;
    return live.some(({ id }) => id === dose.scheduleId)
      ? [{ band, scheduleId: dose.scheduleId, time: dose.clock }]
      : [];
  });
}

/**
 * The plan's latest time since an open dose was due, a rhythm or more later:
 * every day for a daily plan, every week for a weekly one.
 */
function lastRepeatOf(
  band: SlotBand,
  schedule: CanonicalSchedule,
  ctx: RecurrenceContext,
  now: Date,
): Date | null {
  let last: Date | null = null;
  let next: Occurrence | null = {
    scheduleId: schedule.id,
    at: band.at,
    graceUntil: band.at,
    timeOfDay: band.timeOfDay,
  };
  while ((next = advanceRollingOccurrence(schedule, next, ctx))) {
    if (next.at > now) break;
    last = next.at;
  }
  return last;
}

/** The reminder slots of one medication around `now`, and which are answered. */
export async function loadReminderSlots(
  prisma: PrismaClient,
  medication: ReminderMedicationRow,
  userTz: string,
  now: Date,
): Promise<ReminderSlots> {
  const { start: todayStart, end: todayEnd } = getUserTodayBounds(now, userTz);
  const from = new Date(now.getTime() - REMINDER_LOOKBACK_MS);
  // Past today: a snooze may have been set ahead of the next slot.
  const to = new Date(now.getTime() + OVERDUE_LOOKBACK_MS);

  const ctx = buildRecurrenceContext({
    medication: { ...medication, rollingPlans: undefined },
    userTz,
    lastIntakeAt: null,
  });
  // Beside another plan a take of one would answer a slot of the other here.
  const isMixed = mixesRollingPlans({
    schedules: medication.schedules,
    scheduleRevisions: medication.scheduleRevisions ?? [],
  });
  const onLedger = await openOnLedger(prisma, medication, {
    userTz,
    from,
    to,
    now,
  });
  // Every slot around `now`, the ones ahead included: a snooze may answer
  // the next one.
  const slots: ReminderSlot[] = [];
  const ofToday = new Set<ReminderSlot>();
  for (const schedule of medication.schedules) {
    const canonical = buildCanonicalSchedule(schedule);
    const rolling = canonical.rollingIntervalDays !== null;
    const { bands, family } = rolling
      ? {
          bands: onLedger.rolling.filter((b) => b.scheduleId === schedule.id),
          family: fieldShapeFamily(canonical),
        }
      : buildBandsForMedication({
          medication,
          schedule: canonical,
          ctx,
          userTz,
          range: { from, to },
          now,
        });
    const before = onLedger.ofPlanBefore.filter(
      (dose) => dose.scheduleId === schedule.id,
    );
    const ofLivePlan = bands
      .filter(
        ({ at }) =>
          rolling || !isBeforeLiveEra(at, medication.scheduleRevisions),
      )
      .map((band) => {
        const key = reminderSlotKey({
          scheduleId: schedule.id,
          slotInstant: band.at,
        });
        const overdueEnd = onLedger.missedAfter.get(key) ?? band.overdueEnd;
        return overdueEnd > band.overdueEnd ? { ...band, overdueEnd } : band;
      });
    // One of fixed days is missed like any other. Only the dose of the plan it
    // went over to is asked for again at every time of that plan.
    const ofPlanBefore = before.map(({ band, time }) => ({
      ...band,
      timeOfDay: time,
    }));
    for (const band of [...ofLivePlan, ...ofPlanBefore]) {
      if (
        !rolling &&
        pauseTookSlot(band.at, medication, { rolling, timeZone: userTz, now })
      ) {
        continue;
      }
      // The ledger's bands come without their line; this loop knows it.
      notePlannedDose(band.at, canonical.lineId, userTz);
      const slot = reminderSlotOf(band, schedule, {
        ownWindow: (canonical.doseWindows ?? []).some(
          (w) => w.timeOfDay === band.timeOfDay,
        ),
        oneShot: family === "one_shot",
        owed: !predatesMedication(band.at, medication, rolling),
        repeatAt:
          rolling && !ofPlanBefore.includes(band)
            ? lastRepeatOf(band, canonical, ctx, now)
            : null,
      });
      slots.push(slot);
      // A dose of an earlier day is still today's business when it was not
      // overdue as the day began, or when its windows are counted in days.
      // Yesterday evening's missed tablet stays quiet overnight.
      // Nor is one a plan change ended (`superseded-tail.ts`): only the dose of
      // the new plan is asked for.
      if (
        band.at.getTime() <= todayEnd.getTime() &&
        (family !== "daily" ||
          slot.repeatAt !== undefined ||
          (["pending", "due"].includes(openDoseStateAt(slot, todayStart)) &&
            !(band.endedByChange && slot.missedAfter <= now)))
      ) {
        ofToday.add(slot);
      }
    }
  }

  forgetSharedMinutes(slots.map((slot) => slot.slotInstant));
  slots.sort((a, b) => a.slotInstant.getTime() - b.slotInstant.getTime());
  // By the minute: plans due together are one dose, filed under one of them,
  // and a dose of the plan before is filed under that one.
  const answered = new Set(
    slots
      .filter((slot) =>
        isMixed
          ? !onLedger.keys.has(reminderSlotKey(slot)) &&
            !onLedger.ofPlanBefore.some(
              ({ band }) => +band.at === +slot.slotInstant,
            )
          : !onLedger.instants.has(slot.slotInstant.getTime()),
      )
      .map(reminderSlotKey),
  );

  // The doses a snooze can hold, by the today list's own rule.
  const open = slots.filter((s) => !answered.has(reminderSlotKey(s)));
  const { snoozedUntil } = medication;
  const held = slotsHeldBySnooze({
    snoozedUntil,
    snoozedAt: snoozeAnchor(medication),
    doses: open,
    now,
  });
  const snoozedAt = medication.snooze?.snoozedAt ?? null;
  const putOff = snoozedAt
    ? slotsPutOffBySnooze(open, snoozedAt)
    : new Set<number>();
  // A snooze that has just run out brings its doses back whatever day they
  // are of: "remind me later" at 23:35 asks for a reminder after midnight.
  // Once, at the tick that finds it over (and clears it); after that
  // yesterday's dose is quiet again.
  const justOver = snoozedUntil !== null && snoozedUntil <= now;
  const remindable = slots.filter(
    (s) => ofToday.has(s) || (justOver && putOff.has(s.slotInstant.getTime())),
  );
  return {
    remindable: isMixed ? remindable : onePerMinute(remindable),
    answered,
    held,
    putOff,
    snoozedAt,
  };
}
