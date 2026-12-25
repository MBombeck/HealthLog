/**
 * Log past doses over a date range: `GET` (preview) and `POST` (record) on
 * `/api/medications/{id}/intake/backfill`.
 *
 * The open doses come from the server, never from the client: the dose
 * ledger (`dose-state/ledger.ts`) mints the expected slots of the range with
 * the band minter, the schedule eras, the courses and the cadence (weekdays,
 * interval weeks, cyclic weeks, rolling grids) the compliance rate counts,
 * and the resolver (`dose-state/resolve.ts`) says which of them are still
 * open. A slot inside a pause era is left out, as the compliance rate leaves
 * it out of its denominator. What remains is a dose the rate counts as
 * missed, or one still open today, and nothing else.
 *
 * Recording one is a take named for its slot at the slot's own time, through
 * the same attribution and slot write as `POST /api/medications/{id}/intake`,
 * so the result is exactly what taking each dose by hand would store. Stock
 * moves once per newly taken dose (`consumeForIntake`, exactly once per row
 * by its stamp). A slot the run finds already taken writes nothing, which
 * makes a repeated run, or two at once, record each dose once.
 *
 * Past doses wake no reminder and send no per-dose confirmation: the run ends
 * in one silent intake sync for the person's other devices.
 */
import { isUnmeasuredDose } from "@/lib/medications/dose-units";
import { prisma } from "@/lib/db";
import { auditLog } from "@/lib/auth/audit";
import type { SessionUser } from "@/lib/auth/session-user";
import { annotate } from "@/lib/logging/context";
import { invalidateUserMedications } from "@/lib/cache/invalidate";
import { afterDoseChange } from "@/lib/medications/after-dose-change";
import { isInPauseEra } from "@/lib/medications/auto-take";
import {
  dayKeyForScheduledFor,
  refreshDoseDay,
} from "@/lib/medications/dose-day-refresh";
import {
  consumeForIntake,
  resolveUnitsPerDose,
} from "@/lib/medications/inventory/consumption";
import { reconcileOneShotState } from "@/lib/medications/lifecycle";
import { writeIntake } from "@/lib/medications/record-intake/write";
import { localDayWindow } from "@/lib/tz/local-day";
import { daysBetweenDateKeys } from "@/lib/tz/format";
import type { DoseHistoryRow } from "@/lib/medications/scheduling/dose-history";
import {
  DOSE_LEDGER_MEDICATION_INCLUDE,
  loadDoseLedger,
} from "./dose-state/ledger";
import { resolveLedgerSlot } from "./dose-state/resolve";

/** The longest range one request may name, in calendar days. */
export const BACKFILL_MAX_DAYS = 90;

/** Planning rounds for a rolling cadence: one per slot in the worst case. */
const MAX_PLAN_ROUNDS = BACKFILL_MAX_DAYS + 1;

/** The states of a dose that may be logged after the fact. */
const OPEN_STATES = new Set(["due", "overdue", "missed"]);

export interface BackfillRange {
  /** First local day, `YYYY-MM-DD`. */
  from: string;
  /** Last local day, `YYYY-MM-DD`, not after today. */
  to: string;
}

/** Why a range is refused; the route answers 422 with the code. */
export type BackfillRangeRefusal =
  "backfill.range.order" | "backfill.range.future" | "backfill.range.too_long";

/** The refusal of a range, or null when it may be read. */
export function backfillRangeRefusal(
  range: BackfillRange,
  todayKey: string,
): BackfillRangeRefusal | null {
  if (range.to < range.from) return "backfill.range.order";
  if (range.to > todayKey) return "backfill.range.future";
  if (daysBetweenDateKeys(range.from, range.to) + 1 > BACKFILL_MAX_DAYS) {
    return "backfill.range.too_long";
  }
  return null;
}

/**
 * The open slots among ledger rows: a slot row (never an ad-hoc take) whose
 * time has come, that is neither taken nor skipped, and that lies in no pause
 * era. Pure.
 */
export function openBackfillSlots(
  rows: readonly DoseHistoryRow[],
  input: {
    now: Date;
    pauseEras: readonly { pausedAt: Date; resumedAt: Date | null }[];
  },
): Date[] {
  const out: Date[] = [];
  for (const row of rows) {
    if (row.kind !== "slot") continue;
    if (row.at.getTime() > input.now.getTime()) continue;
    const resolved = resolveLedgerSlot(row, input.now);
    if (!resolved || !OPEN_STATES.has(resolved.state)) continue;
    if (isInPauseEra(row.at, input.pauseEras, input.now)) continue;
    out.push(row.at);
  }
  return out.sort((a, b) => a.getTime() - b.getTime());
}

const BACKFILL_MEDICATION_INCLUDE = {
  ...DOSE_LEDGER_MEDICATION_INCLUDE,
  pauseEras: { select: { pausedAt: true, resumedAt: true } },
} as const;

export interface BackfillPlan {
  /** The open slots, oldest first. */
  slots: Date[];
  /** Units the slots take from stock, capped at what is in stock; null without stock. */
  stockUnits: number | null;
}

/**
 * The open doses of one medication over a range of local days, and what they
 * would take from stock. Null when the medication is not the user's.
 */
export async function planBackfill(input: {
  userId: string;
  userTz: string;
  medicationId: string;
  range: BackfillRange;
  now: Date;
}): Promise<BackfillPlan | null> {
  const { userId, userTz, medicationId, range, now } = input;
  const medication = await prisma.medication.findFirst({
    where: { id: medicationId, userId },
    include: BACKFILL_MEDICATION_INCLUDE,
  });
  if (!medication) return null;
  if (medication.asNeeded) return { slots: [], stockUnits: null };
  const rolling = medication.schedules.some(
    (schedule) => (schedule.rollingIntervalDays ?? 0) > 0,
  );

  const from = localDayWindow(range.from, userTz).dayStart;
  const dayEnd = localDayWindow(range.to, userTz).dayEnd;
  const to = new Date(Math.min(dayEnd.getTime() - 1, now.getTime()));
  // A rolling cadence re-anchors at every take, so the slot after an open
  // one appears only once that one counts as taken: plan in rounds, each
  // assuming the slots planned so far, until a round adds nothing.
  const slots: Date[] = [];
  const seen = new Set<number>();
  for (let round = 0; round < MAX_PLAN_ROUNDS; round++) {
    const ledger = await loadDoseLedger({
      medication,
      userId,
      userTz,
      from,
      to,
      now,
      assumeTaken: slots,
    });
    const fresh = openBackfillSlots(
      ledger.rows.filter(
        (row) =>
          row.at.getTime() >= from.getTime() &&
          row.at.getTime() <= to.getTime(),
      ),
      { now, pauseEras: medication.pauseEras },
    ).filter((at) => !seen.has(at.getTime()));
    if (fresh.length === 0) break;
    for (const at of fresh) {
      seen.add(at.getTime());
      slots.push(at);
    }
    if (!rolling) break;
  }
  slots.sort((a, b) => a.getTime() - b.getTime());
  return { slots, stockUnits: await stockUnitsFor(medication, slots, userTz) };
}

/** What `slots` take from stock, capped at the stock on hand; null without any. */
async function stockUnitsFor(
  medication: {
    id: string;
    userId: string;
    dose: string;
    unitsPerDose: Parameters<
      typeof resolveUnitsPerDose
    >[0]["medicationUnitsPerDose"];
    schedules: Parameters<typeof resolveUnitsPerDose>[0]["schedules"];
  },
  slots: readonly Date[],
  userTz: string,
): Promise<number | null> {
  if (slots.length === 0 || isUnmeasuredDose(medication.dose)) return null;
  const stock = await prisma.medicationInventoryItem.aggregate({
    where: {
      userId: medication.userId,
      medicationId: medication.id,
      state: { in: ["ACTIVE", "IN_USE"] },
      unitsRemaining: { gt: 0 },
    },
    _sum: { unitsRemaining: true },
  });
  const onHand = Number(stock._sum.unitsRemaining ?? 0);
  if (!(onHand > 0)) return null;
  const owed = slots.reduce(
    (sum, at) =>
      sum +
      resolveUnitsPerDose({
        scheduledFor: at,
        timeZone: userTz,
        medicationUnitsPerDose: medication.unitsPerDose,
        schedules: medication.schedules,
      }),
    0,
  );
  return Math.round(Math.min(owed, onHand) * 10_000) / 10_000;
}

/**
 * Who records: the route resolves the owner rule (`requireAuth()`), so the
 * writer holds the owner's rights and no shared-access refusal applies.
 */
export interface BackfillContext {
  user: Pick<SessionUser, "id" | "timezone">;
  medicationId: string;
  intakeSource: "API" | "WEB";
  ipAddress: string | null;
  originDeviceToken: string | null;
}

export interface BackfillOutcome {
  /** Doses this run recorded as taken. */
  recorded: number;
  /** Open doses another write took first; nothing stored for them. */
  alreadyTaken: number;
  /** The slots this run recorded, oldest first. */
  slots: Date[];
}

/** Record every open dose of the range as taken at its slot time. */
export async function recordBackfill(
  ctx: BackfillContext,
  range: BackfillRange,
  now: Date,
): Promise<BackfillOutcome | null> {
  const { user, medicationId: id } = ctx;
  const plan = await planBackfill({
    userId: user.id,
    userTz: user.timezone,
    medicationId: id,
    range,
    now,
  });
  if (!plan) return null;

  const outcome: BackfillOutcome = {
    recorded: 0,
    alreadyTaken: 0,
    slots: [],
  };
  const days = new Set<string>();
  for (const slot of plan.slots) {
    // The slot is one the ledger minted, so it is written as that slot's
    // take directly. Re-attributing it by band would bind a rolling slot to
    // the take that anchors the grid rather than to itself.
    const written = await writeIntake({
      userId: user.id,
      medicationId: id,
      canonicalSlot: slot,
      attributionSource: "AUTO",
      scheduledFor: slot,
      skipped: false,
      idempotencyKey: undefined,
      resolvedTakenAt: slot,
      incomingScheduledFor: slot,
      intakeSource: ctx.intakeSource,
      isDelegated: false,
      resolvedInjectionSite: null,
      resolvedDoseTaken: null,
    });
    if (written.kind !== "written") {
      outcome.alreadyTaken += 1;
      continue;
    }
    if (written.consumedTransition) {
      await consumeForIntake({
        client: prisma,
        userId: user.id,
        medicationId: id,
        eventId: written.event.id,
        intakeAt: slot,
      });
    }
    outcome.recorded += 1;
    outcome.slots.push(slot);
    days.add(dayKeyForScheduledFor(slot, user.timezone));
  }

  await auditLog("medication.intake.backfill", {
    userId: user.id,
    ipAddress: ctx.ipAddress,
    details: {
      medicationId: id,
      from: range.from,
      to: range.to,
      recorded: outcome.recorded,
      alreadyTaken: outcome.alreadyTaken,
    },
  });
  annotate({
    action: {
      name: "medication.intake.backfill",
      entity_type: "medication",
      entity_id: id,
    },
    meta: {
      days: daysBetweenDateKeys(range.from, range.to) + 1,
      open: plan.slots.length,
      recorded: outcome.recorded,
      already_taken: outcome.alreadyTaken,
    },
  });

  if (outcome.recorded === 0) return outcome;

  invalidateUserMedications(user.id);
  for (const dayKey of days) {
    await refreshDoseDay({
      userId: user.id,
      medicationId: id,
      dayKey,
      tz: user.timezone,
    });
  }
  const reconciled = await reconcileOneShotState(prisma, id, user.id);
  if (reconciled !== "noop") invalidateUserMedications(user.id);

  // One silent sync for the other devices, and no per-dose confirmation:
  // these doses are past, nothing on a phone is waiting for them.
  afterDoseChange({
    scope: "intakes",
    userId: user.id,
    originDeviceToken: ctx.originDeviceToken,
  });
  return outcome;
}
