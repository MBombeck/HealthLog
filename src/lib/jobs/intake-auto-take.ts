/**
 * v1.42.2 — records each scheduled dose of an `autoMarkTaken` medication as
 * taken once its time has passed.
 *
 * For a person who takes a fixed dose reliably (three supplements every
 * evening) and does not want to confirm it every day, while compliance, the
 * dose history and the Coach still see every dose. Each pass, per opted-in
 * medication:
 *
 *   1. Expands the slots between the floor and now through the canonical
 *      recurrence engine (`occurrencesBetween`, era-aware through
 *      `occurrencesAcrossEras`): daysOfWeek, intervalWeeks, RRULE, cyclic
 *      on/off weeks, several times a day, start and end dates, one-shot, and
 *      a rolling interval counted from the last taken dose. Nothing about the
 *      cadence is re-derived here.
 *   2. Drops slots inside a pause era.
 *   3. Records each remaining slot as taken AT its scheduled instant, marked
 *      `autoRecorded`, unless the person already acted on it.
 *
 * A rolling cadence ("every N days from the last dose") yields only its next
 * slot, so a slot this pass never records would hold it still for good. Under
 * auto-take the cadence therefore steps forward by N, keeping its rhythm,
 * past every slot before the floor, inside a pause era, or already handled
 * by the person (skipped, auto-missed, removed); see `autoTakeRollingAnchor`
 * in `src/lib/medications/auto-take.ts`, which the medication card's next
 * due applies too, so the card shows the slot this pass will record.
 *
 * The floor is the latest of `autoMarkTakenSince` (the option is never
 * applied to history before it was switched on), the medication's creation,
 * and a 7-day catch-up window (a worker that was down for a weekend still
 * fills the gap, but a pass never walks unbounded history).
 *
 * What counts as "already acted on", and is therefore never touched:
 *   - a live row on the slot that is taken, skipped, or auto-missed;
 *   - a tombstone on the slot with no live row: the person removed the dose,
 *     and putting it back would undo their correction;
 *   - a live taken row whose `takenAt` lies in the slot's band (a dose the
 *     person logged off the exact slot instant, early or late).
 * A pending placeholder on the slot (the today projector's or the reminder
 * worker's) is converted in place instead of gaining a sibling. The convert
 * is one conditional UPDATE that re-checks "still pending", so a take or skip
 * the person records at the same moment wins rather than being overwritten.
 *
 * Idempotent: a second pass finds every slot it recorded taken and moves on.
 *
 * A recorded dose then goes through the same follow-ups a manual take does:
 * the inventory consume hook (exactly-once on its stamp, units per dose
 * resolved per slot), the compliance rollup for the slot's day, the server
 * caches, the one-shot lifecycle, and the silent wake that lets the iOS app
 * reconcile its widgets.
 *
 * The hourly auto-miss pass (`intake-auto-skip.ts`) leaves the slots this job
 * owns alone, so the two never write the same slot.
 */
import { OWNED_BY_ACTIVE_ACCOUNT } from "@/lib/account-deletion/active-account";
import type { PrismaClient } from "@/generated/prisma/client";
import { MEDICATION_WINDOW_SELECT } from "@/lib/medications/course-window";

import { TRACKED_INTAKE_WHERE } from "@/lib/medications/intake-tracking";
import {
  autoTakeEligibleWhere,
  autoTakeFloor,
  autoTakeRollingAnchor,
  autoTakeRollingPlans,
  autoTakeRowWindow,
  decideSlot,
  type SlotDecision,
  type SlotRow,
} from "@/lib/medications/auto-take";
import {
  forgetSharedMinutes,
  planFactOf,
} from "@/lib/medications/scheduling/plan-line";
import { isInPauseEra } from "@/lib/medications/scheduling/pause-eras";
import { consumeForIntake } from "@/lib/medications/inventory/consumption";
import {
  slotLockKey,
  withSlotLock,
} from "@/lib/medications/scheduling/slot-lock";
import { reconcileOneShotState } from "@/lib/medications/lifecycle";
import {
  buildBandsForSchedulesWithEras,
  occurrencesAcrossEras,
} from "@/lib/medications/scheduling/schedule-eras";
import {
  occurrencesBetween,
  type Occurrence,
} from "@/lib/medications/scheduling/recurrence";
import { type RollingPlans } from "@/lib/medications/scheduling/rolling-plan-takes";
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
} from "@/lib/medications/scheduling/worker-helpers";
import {
  loadPlanRows,
  plansOfRows,
} from "@/lib/medications/scheduling/rolling-plans-load";
import type { SlotBand } from "@/lib/medications/scheduling/attribution";
import { afterDoseChange } from "@/lib/medications/after-dose-change";
import { isP2002 } from "@/lib/prisma-errors";
import {
  dayKeyForScheduledFor,
  refreshDoseSlot,
} from "@/lib/medications/dose-day-refresh";
import { DEFAULT_TIMEZONE, validTimezoneOr } from "@/lib/tz/format";
import { getEvent } from "@/lib/logging/context";

export {
  autoTakeFloor,
  decideSlot,
  INTAKE_AUTO_TAKE_LOOKBACK_MS,
  type SlotDecision,
} from "@/lib/medications/auto-take";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * A rolling cadence produces its next slot only once the previous one is
 * taken, so a pass that catches up re-expands after each recorded rolling
 * dose. Bounded so a malformed schedule can never spin.
 */
const MAX_EXPANSION_ROUNDS = 16;

export interface IntakeAutoTakePayload {
  triggeredAt?: string;
}

export interface IntakeAutoTakeResult {
  /** Opted-in medications the pass looked at. */
  medicationCount: number;
  /** Slots recorded taken on this pass (inserted + converted). */
  recordedCount: number;
  /** Of those, pending placeholders converted in place. */
  convertedCount: number;
  /** Medications whose share of the pass failed and was skipped. */
  failedCount: number;
  /** Users whose caches were dropped because a dose was recorded. */
  userIds: string[];
}

type AutoTakeClient = Pick<
  PrismaClient,
  | "medication"
  | "medicationIntakeEvent"
  | "medicationInventoryItem"
  | "$transaction"
>;

const SCHEDULE_SELECT = {
  id: true,
  windowStart: true,
  windowEnd: true,
  daysOfWeek: true,
  timesOfDay: true,
  reminderGraceMinutes: true,
  rrule: true,
  rollingIntervalDays: true,
  scheduleType: true,
  cyclicOnWeeks: true,
  cyclicOffWeeks: true,
  doseWindows: true,
  lineId: true,
} as const;

interface AutoTakeMedication {
  id: string;
  userId: string;
  startsOn: Date | null;
  endsOn: Date | null;
  /** #1280 — no slot at or after the instant the course was ended is filled. */
  endedAt: Date | null;
  oneShot: boolean;
  createdAt: Date;
  autoMarkTakenSince: Date | null;
  schedules: Parameters<typeof buildCanonicalSchedule>[0][];
  scheduleRevisions: {
    id: string;
    validFrom: Date;
    validUntil: Date;
    payload: unknown;
    supersededByRevisionId: string | null;
  }[];
  pauseEras: { pausedAt: Date; resumedAt: Date | null }[];
  user: { timezone: string | null };
  rollingPlans?: RollingPlans;
}

/**
 * The slots of one medication that are due by `now` and not before `floor`,
 * in chronological order. Pure; `lastIntakeAt` anchors a rolling cadence.
 */
export function dueAutoTakeSlots(input: {
  medication: AutoTakeMedication;
  userTz: string;
  floor: Date;
  now: Date;
  lastIntakeAt: Date | null;
}): Occurrence[] {
  const { medication, userTz, floor, now } = input;
  const ctx = buildRecurrenceContext({
    medication,
    userTz,
    lastIntakeAt: input.lastIntakeAt,
  });
  const live = medication.schedules.map(buildCanonicalSchedule);
  const slots = occurrencesAcrossEras(
    { from: floor, to: now },
    medication.scheduleRevisions,
    live,
    (schedule, from, to) => occurrencesBetween(schedule, from, to, ctx),
    { oneShot: medication.oneShot },
  );
  forgetSharedMinutes(slots.map((slot) => slot.at));
  const seen = new Set<number>();
  return slots.filter((slot) => {
    const t = slot.at.getTime();
    if (t < floor.getTime() || t > now.getTime()) return false;
    if (isInPauseEra(slot.at, medication.pauseEras, now)) return false;
    // Two schedules on one medication naming the same instant are one slot
    // (the intake row is keyed on the instant, not the schedule).
    if (seen.has(t)) return false;
    seen.add(t);
    return true;
  });
}

/**
 * The attribution bands around the floor..now window, so a dose the person
 * logged off the exact slot instant still claims its slot. Keyed by anchor.
 */
function bandsByAnchor(input: {
  medication: AutoTakeMedication;
  userTz: string;
  floor: Date;
  now: Date;
  lastIntakeAt: Date | null;
}): Map<number, SlotBand> {
  const { medication, userTz, floor, now } = input;
  const ctx = buildRecurrenceContext({
    medication,
    userTz,
    lastIntakeAt: input.lastIntakeAt,
  });
  const groups = buildBandsForSchedulesWithEras({
    medication,
    schedules: medication.schedules.map(buildCanonicalSchedule),
    revisions: medication.scheduleRevisions,
    ctx,
    userTz,
    // A day of padding each side so the first and last slots' neighbours
    // exist and their bands are capped the way the ledger caps them.
    range: {
      from: new Date(floor.getTime() - DAY_MS),
      to: new Date(now.getTime() + DAY_MS),
    },
    now,
  });
  const map = new Map<number, SlotBand>();
  for (const group of groups) {
    for (const band of group.bands) map.set(band.at.getTime(), band);
  }
  return map;
}

/**
 * Run one pass. Pure over the injected client so a unit test drives it with
 * a fake and the integration test with a real Postgres.
 */
export async function runIntakeAutoTakePass(
  prisma: AutoTakeClient,
  options: { nowMs?: number } = {},
): Promise<IntakeAutoTakeResult> {
  const now = new Date(options.nowMs ?? Date.now());

  const medications = (await prisma.medication.findMany({
    // Opted in, active, not paused, not as-needed, intake tracked (a
    // record-only medication expects no dose, so none is recorded).
    where: {
      ...autoTakeEligibleWhere(now),
      ...TRACKED_INTAKE_WHERE,
      ...OWNED_BY_ACTIVE_ACCOUNT,
    },
    select: {
      id: true,
      userId: true,
      ...MEDICATION_WINDOW_SELECT,
      oneShot: true,
      createdAt: true,
      autoMarkTakenSince: true,
      schedules: { select: SCHEDULE_SELECT },
      scheduleRevisions: {
        orderBy: [{ validFrom: "asc" }, { id: "asc" }],
        select: {
          id: true,
          validFrom: true,
          validUntil: true,
          payload: true,
          supersededByRevisionId: true,
        },
      },
      pauseEras: { select: { pausedAt: true, resumedAt: true } },
      user: { select: { timezone: true } },
    },
  })) as AutoTakeMedication[];

  let recordedCount = 0;
  let convertedCount = 0;
  let failedCount = 0;
  const touchedUsers = new Set<string>();

  // Not gated on the Medications module: automatic recording is a standing
  // order, and a dose left out here would read as missed, and leave the stock
  // uncounted, once the module is back on.
  for (const medication of medications) {
    if (!medication.autoMarkTakenSince || medication.schedules.length === 0) {
      continue;
    }
    // One bad row never stops the pass for everyone else: it is named in a
    // warning and the next medication runs.
    try {
      const outcome = await autoTakeOne(prisma, medication, now);
      recordedCount += outcome.recorded;
      convertedCount += outcome.converted;
      if (outcome.recorded > 0) touchedUsers.add(medication.userId);
    } catch (err) {
      failedCount += 1;
      getEvent()?.addWarning(
        `intake-auto-take failed for medication ${medication.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  for (const userId of touchedUsers) {
    // Wakes the person's iOS devices so a widget or Live Activity showing
    // the dose as open reconciles. Coalesced per user, best-effort.
    afterDoseChange({
      scope: "intakes",
      userId,
      originDeviceToken: null,
    });
  }

  return {
    medicationCount: medications.length,
    recordedCount,
    convertedCount,
    failedCount,
    userIds: [...touchedUsers],
  };
}

/** One medication's share of a pass: record its due slots, then follow up. */
async function autoTakeOne(
  prisma: AutoTakeClient,
  medication: AutoTakeMedication,
  now: Date,
): Promise<{ recorded: number; converted: number }> {
  // A stored zone the runtime refuses (or a bare offset) falls back to the
  // default, as in every other job, rather than throwing mid-pass.
  const userTz = validTimezoneOr(medication.user.timezone, DEFAULT_TIMEZONE);
  const floor = autoTakeFloor({
    autoMarkTakenSince: medication.autoMarkTakenSince!,
    createdAt: medication.createdAt,
    now,
  });
  const rolling = medication.schedules.some(
    (s) => s.rollingIntervalDays !== null,
  );

  const outcome = await autoTakeMedication(prisma, {
    medication,
    userTz,
    floor,
    now,
    rolling,
  });
  if (outcome.recorded.length === 0) {
    return { recorded: 0, converted: outcome.converted };
  }

  // The same follow-ups the intake routes run after a manual take.
  const days = new Set<string>();
  for (const slot of outcome.recorded) {
    const dayKey = dayKeyForScheduledFor(slot.at, userTz);
    if (days.has(dayKey)) continue;
    days.add(dayKey);
    await refreshDoseSlot({
      userId: medication.userId,
      medicationId: medication.id,
      scheduledFor: slot.at,
      tz: userTz,
    });
  }
  if (medication.oneShot) {
    await reconcileOneShotState(prisma, medication.id, medication.userId);
  }
  return { recorded: outcome.recorded.length, converted: outcome.converted };
}

async function autoTakeMedication(
  prisma: AutoTakeClient,
  input: {
    medication: AutoTakeMedication;
    userTz: string;
    floor: Date;
    now: Date;
    rolling: boolean;
  },
): Promise<{ recorded: { eventId: string; at: Date }[]; converted: number }> {
  const { userTz, floor, now, rolling } = input;
  let { medication } = input;
  const recorded: { eventId: string; at: Date }[] = [];
  let converted = 0;
  const handled = new Set<number>();

  // Every row of the medication around the window, tombstones included: a
  // tombstone on a slot is the person's removal and must be seen.
  const rows: SlotRow[] = await prisma.medicationIntakeEvent.findMany({
    where: {
      userId: medication.userId,
      medicationId: medication.id,
      ...autoTakeRowWindow(floor, now),
    },
    select: {
      id: true,
      scheduledFor: true,
      takenAt: true,
      skipped: true,
      autoMissed: true,
      deletedAt: true,
      attributionSource: true,
    },
  });

  let lastIntakeAt: Date | null = null;
  if (rolling) {
    const last = await prisma.medicationIntakeEvent.findFirst({
      where: {
        userId: medication.userId,
        medicationId: medication.id,
        deletedAt: null,
        takenAt: { not: null },
      },
      orderBy: [{ takenAt: "desc" }, { id: "desc" }],
      select: { takenAt: true },
    });
    lastIntakeAt = last?.takenAt ?? null;
  }

  const answers = (
    await loadPlanRows(prisma, medication.userId, [medication])
  ).get(medication.id);

  for (let round = 0; round < MAX_EXPANSION_ROUNDS; round++) {
    const plans = plansOfRows(medication, userTz, answers);
    if (plans) {
      medication = {
        ...medication,
        rollingPlans: autoTakeRollingPlans({
          medication,
          userTz,
          floor,
          now,
          rows,
          plans,
        }),
      };
    }
    // A rolling cadence steps past the slots this pass will never record
    // (before the floor, paused, skipped, removed), so it cannot stall on
    // one; the card's next due reads the same anchor.
    const anchor = rolling
      ? autoTakeRollingAnchor({
          medication,
          userTz,
          floor,
          now,
          lastIntakeAt,
          rows,
        })
      : lastIntakeAt;
    const slots = dueAutoTakeSlots({
      medication,
      userTz,
      floor,
      now,
      lastIntakeAt: anchor,
    }).filter((slot) => !handled.has(slot.at.getTime()));
    if (slots.length === 0) break;
    const bands = bandsByAnchor({
      medication,
      userTz,
      floor,
      now,
      lastIntakeAt: anchor,
    });

    const expectedSlots = new Set(bands.keys());
    // A plan counted from the last dose has no band where it was answered:
    // beside another its dose took the place of that one's.
    const takes = new Set(
      [...(plans?.values() ?? [])].flatMap((plan) =>
        plan.takes.map((take) => take.getTime()),
      ),
    );
    for (const row of rows) {
      if (row.takenAt && takes.has(row.takenAt.getTime())) {
        expectedSlots.add(row.scheduledFor.getTime());
      }
    }
    let recordedRolling = false;
    for (const slot of slots) {
      handled.add(slot.at.getTime());
      const isRollingSlot =
        medication.schedules.find((s) => s.id === slot.scheduleId)
          ?.rollingIntervalDays != null;
      const decision = decideSlot(
        slot.at,
        rows,
        isRollingSlot ? null : (bands.get(slot.at.getTime()) ?? null),
        // Every expected slot around the window: a take sitting on one of
        // them is that slot's dose, never a nearby take of this one.
        expectedSlots,
      );
      const written = await recordDecision(prisma, {
        decision,
        medication,
        at: slot.at,
      });
      if (!written) continue;
      recorded.push({ eventId: written.id, at: slot.at });
      if (decision.kind === "convert") converted++;
      // Keep the in-memory view current so a later slot's nearby-take check
      // and a rolling re-expansion see this dose.
      rows.push({
        id: written.id,
        scheduledFor: slot.at,
        takenAt: slot.at,
        skipped: false,
        autoMissed: false,
        deletedAt: null,
      });
      answers?.push({
        scheduledFor: slot.at,
        takenAt: slot.at,
        skipped: false,
      });
      if (isRollingSlot) {
        recordedRolling = true;
        if (!lastIntakeAt || slot.at.getTime() > lastIntakeAt.getTime()) {
          lastIntakeAt = slot.at;
        }
      }
    }
    // Only a rolling cadence yields new slots after a recorded dose.
    if (!recordedRolling) break;
  }

  return { recorded, converted };
}

/** The automatic take and its stock, in one transaction on the slot's lock. */
async function recordDecision(
  prisma: AutoTakeClient,
  input: Parameters<typeof applyDecision>[1],
): Promise<{ id: string } | null> {
  const { userId, id: medicationId } = input.medication;
  const key = slotLockKey({ userId, medicationId, slot: input.at });
  try {
    return await withSlotLock(prisma, key, async (tx) => {
      const written = await applyDecision(tx, input);
      if (written) {
        await consumeForIntake({
          client: tx,
          userId,
          medicationId,
          eventId: written.id,
          intakeAt: input.at,
        });
      }
      return written;
    });
  } catch (err) {
    // A placeholder minted for the same slot between the read and this
    // insert. The next pass converts it.
    if (isP2002(err)) return null;
    throw err;
  }
}

async function applyDecision(
  prisma: Pick<AutoTakeClient, "medicationIntakeEvent">,
  input: {
    decision: SlotDecision;
    medication: AutoTakeMedication;
    at: Date;
  },
): Promise<{ id: string } | null> {
  const { decision, medication, at } = input;
  if (decision.kind === "leave") return null;

  if (decision.kind === "convert") {
    // Conditional: still pending at the moment of the write. A take or skip
    // the person records concurrently makes this match nothing.
    const { count } = await prisma.medicationIntakeEvent.updateMany({
      where: {
        id: decision.rowId,
        deletedAt: null,
        takenAt: null,
        skipped: false,
        autoMissed: false,
      },
      data: {
        takenAt: at,
        autoRecorded: true,
        takenVia: "AUTO",
        doseTaken: null,
        syncVersion: { increment: 1 },
        ...planFactOf(at),
      },
    });
    return count === 1 ? { id: decision.rowId } : null;
  }

  return prisma.medicationIntakeEvent.create({
    data: {
      userId: medication.userId,
      medicationId: medication.id,
      scheduledFor: at,
      takenAt: at,
      skipped: false,
      // The server wrote it, as for the projector's and the reminder
      // worker's slot rows; `autoRecorded` says which server path.
      source: "REMINDER",
      autoRecorded: true,
      takenVia: "AUTO",
      ...planFactOf(at),
    },
    select: { id: true },
  });
}
