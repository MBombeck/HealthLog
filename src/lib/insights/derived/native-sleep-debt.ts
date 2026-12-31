/**
 * The sleep debt a device reports, as against the rolling balance HealthLog
 * computes itself (`sleep-debt.ts`).
 *
 * A WHOOP sleep record splits the night's sleep need into components, and the
 * debt component is stored as a `SLEEP_DEBT` row beside the night's
 * `SLEEP_NEED`. Which of the two debts a user sees is the choice their
 * `sleepDebt` source ladder already expresses: the first source on it that
 * has a figure right now. The default ladder puts the device first, so
 * someone wearing the band reads the number the band's own app shows them,
 * and everyone else, or a user who ranks COMPUTED first, keeps the balance.
 *
 * One resolution serves every reader. The sleep page, the dashboard summary
 * and the Coach snapshot all hand the result of `loadNativeSleepDebt` to
 * `computeSleepRhythmFromNights`, and readiness hands it to
 * `sleepDebtFactor`, so no two of them can show a different debt for the
 * same moment. `sleep-debt-ladder-guard.test.ts` holds every caller of
 * `computeSleepDebt` to that.
 */
import type {
  MeasurementSource,
  MeasurementType,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { parseSourcePriority } from "@/lib/validations/source-priority";
import { resolveSleepDebtSource } from "@/lib/validations/sleep-debt-source";

/**
 * How old a device's debt may be and still stand for "now". It is written at
 * the end of a night's sleep and describes the need of the night that
 * follows, so it holds through that day and into the next morning. Past 36
 * hours the band was not worn for a night and the figure describes a state
 * that has moved on; the computed balance takes over.
 */
export const NATIVE_SLEEP_DEBT_MAX_AGE_MS = 36 * 60 * 60 * 1000;

/** A device's current sleep debt, already resolved against the ladder. */
export interface NativeSleepDebt {
  source: MeasurementSource;
  /** The device's sleep debt, minutes. */
  debtMinutes: number;
  /**
   * The device's sleep need from the same record, minutes, or null when the
   * record carried none. Kept with the debt so the pair comes from one model.
   */
  needMinutes: number | null;
}

/** The slice of a measurement row the pick reads. */
export interface NativeSleepDebtRow {
  type: MeasurementType;
  source: MeasurementSource;
  value: number;
  measuredAt: Date;
}

const DEBT_TYPE = "SLEEP_DEBT" satisfies MeasurementType;
const NEED_TYPE = "SLEEP_NEED" satisfies MeasurementType;

/**
 * Pick the device debt a user's ladder selects from the recent rows, or null
 * when the ladder lands on COMPUTED. Pure: `rows` are the `SLEEP_DEBT` and
 * `SLEEP_NEED` rows inside the freshness window, in any order.
 */
export function pickNativeSleepDebt(
  rows: readonly NativeSleepDebtRow[],
  priorityJson: unknown,
): NativeSleepDebt | null {
  const latestDebt = new Map<MeasurementSource, NativeSleepDebtRow>();
  for (const row of rows) {
    if (row.type !== DEBT_TYPE) continue;
    if (!Number.isFinite(row.value) || row.value < 0) continue;
    const held = latestDebt.get(row.source);
    if (!held || row.measuredAt.getTime() > held.measuredAt.getTime()) {
      latestDebt.set(row.source, row);
    }
  }
  if (latestDebt.size === 0) return null;

  const source = resolveSleepDebtSource(
    parseSourcePriority(priorityJson),
    new Set(latestDebt.keys()),
  );
  const debt = latestDebt.get(source);
  if (!debt) return null;

  // The need of the same record: same source, same instant (both rows carry
  // the sleep's end).
  const need = rows.find(
    (row) =>
      row.type === NEED_TYPE &&
      row.source === source &&
      row.measuredAt.getTime() === debt.measuredAt.getTime() &&
      Number.isFinite(row.value) &&
      row.value > 0,
  );
  return {
    source,
    debtMinutes: Math.round(debt.value),
    needMinutes: need ? Math.round(need.value) : null,
  };
}

/**
 * Read a user's recent device sleep-debt rows and resolve them against their
 * `sleepDebt` ladder. One indexed read, bounded by the window: both types are
 * written once per night. Null for a user without a device debt, which is
 * every user who does not wear one.
 */
export async function loadNativeSleepDebt(
  userId: string,
  priorityJson: unknown,
  now: Date = new Date(),
): Promise<NativeSleepDebt | null> {
  const rows = await prisma.measurement.findMany({
    where: {
      userId,
      // Named as literals: both are once-a-night types no device streams.
      type: { in: ["SLEEP_DEBT", "SLEEP_NEED"] },
      deletedAt: null,
      measuredAt: {
        gte: new Date(now.getTime() - NATIVE_SLEEP_DEBT_MAX_AGE_MS),
        lte: now,
      },
    },
    orderBy: { measuredAt: "desc" },
    select: { type: true, source: true, value: true, measuredAt: true },
  });
  return pickNativeSleepDebt(rows, priorityJson);
}
