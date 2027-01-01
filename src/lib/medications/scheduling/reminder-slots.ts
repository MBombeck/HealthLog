/**
 * The doses the reminders speak about, on the dose windows every other
 * surface reads.
 *
 * Each slot carries the three instants of its band (`doseInstantsOfBand`):
 * when the dose is due, since when it is overdue, after when it is missed.
 * A reminder may say "overdue" or "missed" only when the dose is.
 *
 * The windows are shared, the attribution is not: which slot a take or a
 * skip answers is decided here a second time ({@link answeredSlots}), beside
 * the dose ledger (`reconstructDoseHistory`), over the narrow read a tick can
 * afford. The two follow the same rules; a new reader takes the ledger.
 *
 * What stays the reminder's own is when it speaks: `announceFrom` and
 * `announceUntil` span the reminders that announce the dose, at its time and
 * not when a day-wide window opens the day before.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import {
  DOSE_LEDGER_MEDICATION_INCLUDE,
  loadDoseLedger,
} from "@/lib/medications/dose-state/ledger";
import {
  doseInstantsOfBand,
  openDoseStateAt,
  type SlotOutcome,
} from "@/lib/medications/dose-state/resolve";
import {
  attributeIntakeToSlot,
  type SlotBand,
} from "@/lib/medications/scheduling/attribution";
import { TRACKED_INTAKE_EVENT_WHERE } from "@/lib/medications/intake-tracking";
import { buildBandsForMedication } from "@/lib/medications/scheduling/band-minter";
import {
  nearestAnchorBand,
  slotOfSkip,
} from "@/lib/medications/scheduling/dose-history";
import { effectiveGraceMinutes } from "@/lib/medications/scheduling/grace";
import {
  liveEraStart,
  predatesMedication,
} from "@/lib/medications/scheduling/live-era";
import { OVERDUE_LOOKBACK_MS } from "@/lib/medications/scheduling/next-due";
import { pauseTookSlot } from "@/lib/medications/scheduling/pause-eras";
import { loadRollingPlans } from "@/lib/medications/scheduling/rolling-plans-load";
import { loadRollingAnchors } from "@/lib/medications/scheduling/rolling-anchor";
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
  opts: { ownWindow: boolean; oneShot: boolean; owed: boolean },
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
  };
}

/** What the reminder reads of a medication row. */
export type ReminderMedicationRow = WorkerMedicationRow & {
  userId: string;
  schedules: WorkerScheduleRow[];
  scheduleRevisions?: readonly { validUntil: Date; payload?: unknown }[] | null;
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

interface OwnedBand {
  scheduleId: string;
  band: SlotBand;
  /** Of a plan counted from the last dose. */
  rolling: boolean;
}

type RecordedDose = SlotOutcome & {
  scheduledFor: Date;
  attributionSource: string;
  updatedAt: Date;
};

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

/**
 * The slots recorded doses answer. A take binds to the slot whose window it
 * falls in; a skip to the slot it is for (`slotOfSkip`), of a plan counted from
 * the last dose only to one at its minute, because the plan's position is
 * already past the doses skipped (`loadRollingAnchors`); a take the person
 * pinned to the slot they name. A released pin (`scheduledFor` is `takenAt`)
 * answers none. Each binds to one slot, over all schedule rows of the
 * medication at once.
 */
function answeredSlots(
  bands: readonly OwnedBand[],
  recorded: readonly RecordedDose[],
  eraStart: number | null,
): Set<string> {
  const pool = bands.map((b) => b.band);
  const fixed = bands.flatMap((b) => (b.rolling ? [] : [b.band]));
  const out = new Set<string>();
  for (const dose of recorded) {
    const pinned = dose.attributionSource === "USER_PIN";
    let band: SlotBand | null | undefined = null;
    if (dose.skipped) {
      // Skipped under the plan before: only a slot at the same minute is still
      // meant, never the next one of the plan that replaced it.
      const ofPlanBefore =
        eraStart !== null && dose.scheduledFor.getTime() < eraStart;
      band =
        nearestAnchorBand(dose.scheduledFor, pool) ??
        (ofPlanBefore ? null : slotOfSkip(dose.scheduledFor, fixed));
    } else if (
      dose.takenAt &&
      !pinned &&
      // Taken before the plan changed, for a slot after it.
      (eraStart === null || dose.takenAt.getTime() >= eraStart)
    ) {
      band = attributeIntakeToSlot(dose.takenAt, pool)?.band;
    } else if (
      dose.takenAt &&
      dose.scheduledFor.getTime() !== dose.takenAt.getTime()
    ) {
      band = nearestAnchorBand(dose.scheduledFor, pool);
    }
    // Every plan due at that minute: one row is all it can hold.
    for (const { scheduleId, band: due } of bands) {
      if (due.at.getTime() === band?.at.getTime()) {
        out.add(reminderSlotKey({ scheduleId, slotInstant: due.at }));
      }
    }
  }
  return out;
}

/** The slots the dose ledger holds no open dose at. */
async function answeredOnLedger(
  prisma: PrismaClient,
  { id, userId }: { id: string; userId: string },
  slots: readonly ReminderSlot[],
  window: { userTz: string; from: Date; to: Date; now: Date },
): Promise<Set<string>> {
  const medication = await prisma.medication.findFirst({
    where: { id, userId },
    include: DOSE_LEDGER_MEDICATION_INCLUDE,
  });
  if (!medication) return new Set();
  const ledger = await loadDoseLedger({ medication, userId, ...window });
  const open = new Set(
    [
      ...ledger.rows.flatMap(({ kind, status, band }) =>
        kind === "slot" && band && ["upcoming", "missed"].includes(status)
          ? [band]
          : [],
      ),
      ...ledger.openRollingBands,
    ].map((band) =>
      reminderSlotKey({
        scheduleId: band.scheduleId ?? "",
        slotInstant: band.at,
      }),
    ),
  );
  return new Set(slots.map(reminderSlotKey).filter((key) => !open.has(key)));
}

/**
 * The latest take, which a rolling cadence counts its next dose from; not
 * read for a calendar one, which ignores it.
 */
async function lastTakeOf(
  prisma: PrismaClient,
  medication: ReminderMedicationRow,
): Promise<Date | null> {
  if (medication.schedules.every((s) => s.rollingIntervalDays === null)) {
    return null;
  }
  const row = await prisma.medicationIntakeEvent.findFirst({
    where: {
      userId: medication.userId,
      medicationId: medication.id,
      deletedAt: null,
      takenAt: { not: null },
    },
    orderBy: [{ takenAt: "desc" }, { id: "desc" }],
    select: { takenAt: true },
  });
  return row?.takenAt ?? null;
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
  // The live rows describe the slots since the last schedule change only; a
  // dose recorded before it belongs to the plan it replaced.
  const era = liveEraStart(medication.scheduleRevisions)?.getTime() ?? null;

  const lastTake = await lastTakeOf(prisma, medication);
  const rollingAnchorOf = await loadRollingAnchors(prisma, {
    userId: medication.userId,
    userTz,
    medications: [medication],
    lastIntakeAt: () => lastTake,
  });
  const plans = await loadRollingPlans(prisma, {
    userId: medication.userId,
    userTz,
    medications: [medication],
  });
  const ctx = buildRecurrenceContext({
    medication: { ...medication, rollingPlans: plans.get(medication.id) },
    userTz,
    lastIntakeAt: rollingAnchorOf(medication.id),
  });
  // Every slot around `now`, the ones ahead included: a snooze may answer
  // the next one.
  const slots: ReminderSlot[] = [];
  const ofToday = new Set<ReminderSlot>();
  const owned: OwnedBand[] = [];
  for (const schedule of medication.schedules) {
    const canonical = buildCanonicalSchedule(schedule);
    const rolling = canonical.rollingIntervalDays !== null;
    const { bands, family } = buildBandsForMedication({
      medication,
      schedule: canonical,
      ctx,
      userTz,
      range: { from, to },
      now,
      includeOpenRollingOccurrence: true,
    });
    for (const band of bands) {
      if (era !== null && band.at.getTime() < era) continue;
      if (
        pauseTookSlot(band.at, medication, { rolling, timeZone: userTz, now })
      ) {
        continue;
      }
      owned.push({ scheduleId: schedule.id, band, rolling });
      const slot = reminderSlotOf(band, schedule, {
        ownWindow: (canonical.doseWindows ?? []).some(
          (w) => w.timeOfDay === band.timeOfDay,
        ),
        oneShot: family === "one_shot",
        owed: !predatesMedication(band.at, medication, rolling),
      });
      slots.push(slot);
      // A dose of an earlier day is still today's business when it was not
      // overdue as the day began, or when its windows are counted in days.
      // Yesterday evening's missed tablet stays quiet overnight.
      if (
        band.at.getTime() <= todayEnd.getTime() &&
        (family !== "daily" ||
          ["pending", "due"].includes(openDoseStateAt(slot, todayStart)))
      ) {
        ofToday.add(slot);
      }
    }
  }

  const recorded = await prisma.medicationIntakeEvent.findMany({
    where: {
      medicationId: medication.id,
      userId: medication.userId,
      deletedAt: null,
      ...TRACKED_INTAKE_EVENT_WHERE,
      scheduledFor: { gte: from, lte: todayEnd },
    },
    select: {
      scheduledFor: true,
      takenAt: true,
      skipped: true,
      attributionSource: true,
      updatedAt: true,
    },
  });
  // A skip and a pin are decisions, dated by the row's last write; an
  // ordinary take is dated by itself.
  const ofThisEra = recorded.filter((dose) => {
    if (era === null || dose.scheduledFor.getTime() >= era) return true;
    const actionAt =
      dose.skipped || dose.attributionSource === "USER_PIN"
        ? dose.updatedAt
        : dose.takenAt;
    return actionAt !== null && actionAt.getTime() >= era;
  });
  slots.sort((a, b) => a.slotInstant.getTime() - b.slotInstant.getTime());
  // Beside another plan a take of one would answer a slot of the other here.
  const answered = plans.has(medication.id)
    ? await answeredOnLedger(prisma, medication, slots, {
        userTz,
        from,
        to,
        now,
      })
    : answeredSlots(owned, ofThisEra, era);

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
    remindable: plans.has(medication.id)
      ? remindable
      : onePerMinute(remindable),
    answered,
    held,
    putOff,
    snoozedAt,
  };
}
