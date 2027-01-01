/**
 * A medication's next dose: the one answer the list, the detail page, the
 * dashboard and the MCP schedule tool give.
 *
 * It is the earliest dose still open (`due` or `overdue`) on the dose ledger,
 * else one counted from the last dose that nobody answered in its window, else
 * the earliest one ahead. A dose already answered, or past its miss cutoff, is
 * nobody's next dose. The list, the detail page and the tool used
 * to search the stored anchors on their own and take the latest open slot, so
 * they could ask for a dose the dashboard already showed as taken.
 */
import { defaultDoseBand } from "@/lib/analytics/compliance/dose-status";
import { prisma } from "@/lib/db";
import { loadAutoTakeRollingAnchors } from "@/lib/medications/auto-take";
import { medicationWindow } from "@/lib/medications/course-window";
import {
  loadDoseLedgers,
  type DoseLedger,
  type DoseLedgerMedication,
} from "@/lib/medications/dose-state/ledger";
import {
  resolveDoseState,
  resolveLedgerSlot,
  type ResolvedDose,
} from "@/lib/medications/dose-state/resolve";
import { dueSchedules } from "@/lib/medications/intake-tracking";
import { fieldShapeFamily } from "@/lib/medications/scheduling/cadence-family";
import { liveEraStart } from "@/lib/medications/scheduling/live-era";
import {
  computeNextDue,
  OVERDUE_LOOKBACK_MS,
  toResolvedSlotMark,
} from "@/lib/medications/scheduling/next-due";
import type { RollingPlans } from "@/lib/medications/scheduling/rolling-plan-takes";
import { slotDosesAt } from "@/lib/medications/scheduling/slot-dose";
import { withRollingTakes } from "@/lib/medications/rolling-takes";
import type { SlotDose } from "@/lib/medications/slot-dose-text";
import { getUserTodayBounds } from "@/lib/tz/local-day";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface NextDose extends ResolvedDose {
  /** The slot's "HH:mm" label, or null for a dose the ledger has not minted. */
  timeOfDay: string | null;
  /** The live schedule the dose belongs to. */
  scheduleId: string | null;
  /** The amount that dose is for. */
  slotDose: SlotDose | null;
  /** Overdue past its own window, for a dose counted from the last one. */
  pastWindow?: true;
}

interface NextDoseInput {
  userId: string;
  userTz: string;
  now: Date;
  medications: readonly DoseLedgerMedication[];
}

/** The next dose of each medication that has one, by medication id. */
export async function loadNextDoses(
  input: NextDoseInput,
): Promise<Map<string, NextDose>> {
  return (await loadNextDosesWithLedgers(input)).next;
}

/** {@link loadNextDoses} with the ledgers it read, for a caller that counts. */
export async function loadNextDosesWithLedgers(
  input: NextDoseInput,
): Promise<{ next: Map<string, NextDose>; ledgers: Map<string, DoseLedger> }> {
  const { userId, userTz, now, medications } = input;
  const out = new Map<string, NextDose>();
  if (medications.length === 0) return { next: out, ledgers: new Map() };
  const { start, end } = getUserTodayBounds(now, userTz);
  const ledgers = await loadDoseLedgers({
    userId,
    userTz,
    now,
    // Back as far as the widest late tail, so an old answered slot cannot
    // come back as open; two days ahead for the next one.
    ledgers: medications.map((medication) => ({
      medication,
      from: new Date(start.getTime() - OVERDUE_LOOKBACK_MS),
      to: new Date(end.getTime() + 2 * DAY_MS),
    })),
  });
  // A rolling cadence under auto-take stands where the job will record next
  // (see `auto-take.ts`), not on the last stored take.
  const { anchorOf, plansOf } = await loadAutoTakeRollingAnchors(prisma, {
    userId,
    medicationIds: medications.filter((m) => m.autoMarkTaken).map((m) => m.id),
    now,
    userTz,
    lastIntakeAt: (id) => ledgers.get(id)?.rollingAnchor ?? null,
    rollingPlans: (id) => ledgers.get(id)?.rollingPlans,
  });
  for (const medication of await withRollingTakes(
    prisma,
    userId,
    medications,
  )) {
    const ledger = ledgers.get(medication.id);
    if (!ledger) continue;
    const dose =
      nextOnLedger(medication, ledger, now) ??
      nextBeyondLedger(medication, ledger, anchorOf(medication.id), {
        userTz,
        now,
        rollingPlans: plansOf(medication.id),
      });
    if (!dose) continue;
    const slotDose = slotDosesAt(medication, userTz, [
      dose.slotInstant,
    ]).publish(dose.slotInstant, dose.scheduleId);
    out.set(medication.id, { ...dose, slotDose });
  }
  return { next: out, ledgers };
}

function nextOnLedger(
  medication: DoseLedgerMedication,
  ledger: DoseLedger,
  now: Date,
): Omit<NextDose, "slotDose"> | null {
  const doses = [
    ...ledger.rows.map((row) => ({
      band: row.band,
      timeOfDay: row.timeOfDay,
      resolved: resolveLedgerSlot(row, now),
    })),
    ...(medication.autoMarkTaken ? [] : ledger.openRollingBands).map(
      (band) => ({
        band,
        timeOfDay: band.timeOfDay,
        resolved: resolveDoseState(band, null, now),
      }),
    ),
  ];
  const earliest = (states: readonly string[]) =>
    doses
      .filter((d) => d.resolved && states.includes(d.resolved.state))
      .sort(
        (a, b) =>
          a.resolved!.slotInstant.getTime() - b.resolved!.slotInstant.getTime(),
      )[0];
  const stillOpen = ledger.stillOpenRollingBands
    .toSorted((a, b) => +a.at - +b.at)
    .map((band) => ({
      band,
      timeOfDay: band.timeOfDay,
      resolved: {
        ...resolveDoseState(band, null, now),
        pastWindow: true as const,
      },
    }))[0];
  const next =
    earliest(["due", "overdue"]) ?? stillOpen ?? earliest(["pending"]);
  if (!next?.resolved) return null;
  const { timeOfDay } = next;
  return {
    ...next.resolved,
    timeOfDay,
    scheduleId:
      medication.schedules.find((s) => s.id === next.band?.scheduleId)?.id ??
      null,
  };
}

/**
 * The next dose past the ledger's two days, resolved on the default band for
 * its cadence: the ledger mints it only once it comes near.
 */
function nextBeyondLedger(
  medication: DoseLedgerMedication,
  ledger: DoseLedger,
  lastIntakeAt: Date | null,
  {
    userTz,
    now,
    rollingPlans,
  }: { userTz: string; now: Date; rollingPlans?: RollingPlans },
): Omit<NextDose, "slotDose"> | null {
  const schedules = dueSchedules(medication).filter(
    (s) => s.scheduleType !== "PRN",
  );
  const next = computeNextDue({
    medication: {
      id: medication.id,
      ...medicationWindow(medication),
      oneShot: medication.oneShot,
      createdAt: medication.createdAt,
      rollingPlans,
    },
    schedules,
    now,
    userTz,
    lastIntakeAt,
    // An occurrence already answered (taken, skipped or closed by the
    // auto-miss pass) is nobody's next dose: the search walks past it.
    resolvedSlots: [...ledger.intakes, ...ledger.intakesAhead]
      .filter((i) => i.takenAt !== null || i.skipped || i.autoMissed)
      .map(toResolvedSlotMark),
    eraStart: liveEraStart(medication.scheduleRevisions),
  });
  const schedule = schedules.find((s) => s.id === next?.scheduleId);
  if (!next || !schedule) return null;
  const resolved = resolveDoseState(
    defaultDoseBand(next.at, fieldShapeFamily(schedule)),
    null,
    now,
  );
  if (!["pending", "due", "overdue"].includes(resolved.state)) return null;
  return { ...resolved, timeOfDay: null, scheduleId: schedule.id };
}

/** The next dose as the list and the detail answer publish it. */
export function nextDueFields(next: NextDose | null) {
  return {
    nextDueAt: next?.slotInstant.toISOString() ?? null,
    nextDueOverdue: next?.state === "overdue",
    nextDose: next?.slotDose ?? null,
  };
}
