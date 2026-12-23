/**
 * Cycle export summary — the shared read both the FHIR Observation emitter
 * and the doctor-PDF cycle section consume, so the two surfaces describe
 * identical numbers (the source-of-truth property the export family holds).
 *
 * Reads cycle data scoped to `userId` + `deletedAt: null`. Computes the
 * concise clinical summary: last menstrual period (LMP), recent observed
 * cycles, average length + variability, average period length, and the
 * current phase. Pure stats; no prediction (predictions are forecasts, not
 * a clinical record of what happened).
 *
 * `notesEncrypted` is NEVER touched here — the export summary is
 * statistics only, so no plaintext free-text ever reaches a report surface
 * through this path.
 */
import { prisma } from "@/lib/db";
import { median, mad } from "@/lib/cycle/prediction";
import { phaseForDay } from "@/lib/cycle/phase";
import { dayDiff, addDays } from "@/lib/cycle/day-math";
import {
  HARD_CYCLE_MAX,
  LUTEAL_DEFAULT,
  POPULATION_DEFAULT_CYCLE,
  type CyclePhase,
} from "@/lib/cycle/types";
import {
  resolvePregnancyState,
  resolvePregnancyStateDuring,
} from "@/lib/cycle/pregnancy";
import { loadPregnancyFields } from "@/lib/cycle/pregnancy-store";
import { userDayKey } from "@/lib/tz/format";

/** One observed cycle in the recent-cycles table. */
export interface CycleExportCycle {
  /** YYYY-MM-DD period start. */
  startDate: string;
  /** Observed cycle length in days (start→next start), null for the open cycle. */
  lengthDays: number | null;
  /** Observed period (bleeding) length in days, null when unknown. */
  periodLengthDays: number | null;
}

/** The concise cycle summary surfaced in FHIR + the doctor PDF. */
export interface CycleExportSummary {
  /** YYYY-MM-DD of the newest period start on or before the report's last day (LMP). */
  lastPeriodStart: string | null;
  /** Observed cycles within the window, newest first (capped). */
  recentCycles: CycleExportCycle[];
  /** Count of observed cycles within the window, the ones behind the stats. */
  observedCycleCount: number;
  /** Median observed cycle length (days). Null with < 1 completed cycle. */
  averageCycleLengthDays: number | null;
  /**
   * Cycle-length variability (days) — the median absolute deviation of the
   * observed lengths, a robust spread measure. Null with < 2 cycles.
   */
  cycleLengthVariabilityDays: number | null;
  /** Median observed period length (days). Null when no period length known. */
  averagePeriodLengthDays: number | null;
  /** The phase the report date falls in, or null when it can't be resolved. */
  currentPhase: CyclePhase | null;
  /**
   * The pregnancy or postpartum state that holds on the report date,
   * or null. Dates and counts only; while it holds `currentPhase` is null.
   */
  pregnancy: CycleExportPregnancy | null;
}

/** The pregnancy block of the export summary (v1.49). */
export interface CycleExportPregnancy {
  state: "PREGNANT" | "POSTPARTUM";
  startDate: string | null;
  dueDate: string | null;
  deliveryDate: string | null;
  /** Completed weeks and days on the report date (PREGNANT only). */
  gestationalWeeks: number | null;
  gestationalDays: number | null;
  /** Completed weeks since the delivery on the report date (POSTPARTUM). */
  postpartumWeek: number | null;
}

/**
 * The pregnancy block of a report over `[from, asOf]`: the state as it stood
 * on the last day of the range it held (`resolvePregnancyStateDuring`), or
 * null when it held on none of them. `heldOnAsOf` says whether it still held
 * on the report's last day, which is what pauses the current phase.
 */
async function exportPregnancy(
  userId: string,
  from: string,
  asOf: string,
): Promise<{ block: CycleExportPregnancy; heldOnAsOf: boolean } | null> {
  const profile = await loadPregnancyFields(prisma, userId);
  if (!profile) return null;
  const resolved = resolvePregnancyStateDuring(profile, from, asOf);
  if (!resolved.state) return null;
  return {
    block: {
      state: resolved.state,
      startDate: profile.pregnancyStartDate,
      dueDate: resolved.dueDate,
      deliveryDate: resolved.deliveryDate,
      gestationalWeeks: resolved.gestationalAge?.weeks ?? null,
      gestationalDays: resolved.gestationalAge?.days ?? null,
      postpartumWeek: resolved.postpartumWeek,
    },
    heldOnAsOf: resolvePregnancyState(profile, asOf).state !== null,
  };
}

/**
 * The cycle summary of a doctor report over `[start, end]`, read in the
 * report zone: the phase on the last day, the pregnancy as it stood in the
 * range.
 */
export function buildCycleReportSummary(
  userId: string,
  start: Date,
  end: Date,
  reportTz: string,
): Promise<CycleExportSummary | null> {
  return buildCycleExportSummary(
    userId,
    userDayKey(start, reportTz),
    userDayKey(end, reportTz),
  );
}

/** Max observed cycles surfaced in the recent-cycles table. */
const RECENT_CYCLES_CAP = 12;

/**
 * Build the cycle export summary for a user over the calendar days
 * `[from, asOf]`. Only cycles that overlap the window count, for the table,
 * the averages and the last period alike: the summary is printed under a
 * stated period, and a share link promises nothing older than that. The first
 * one may have begun before `from`, the way an illness that was still running
 * is listed. Nothing recorded after `asOf` is told: a cycle that was still
 * open on that day has no length yet. Returns null when no cycle and no
 * pregnancy fall into the window (the caller then omits the section).
 */
export async function buildCycleExportSummary(
  userId: string,
  from: string,
  asOf: string,
): Promise<CycleExportSummary | null> {
  const started = await prisma.menstrualCycle.findMany({
    where: {
      userId,
      deletedAt: null,
      isPredicted: false,
      startDate: { lte: asOf },
    },
    orderBy: { startDate: "asc" },
    select: {
      startDate: true,
      endDate: true,
      periodEndDate: true,
      lengthDays: true,
      ovulationDate: true,
    },
  });
  const pregnancyRead = await exportPregnancy(userId, from, asOf);
  const pregnancy = pregnancyRead?.block ?? null;

  // The day a cycle ended, when that is known by `asOf`: its stored end, else
  // the day before the next start.
  const cycles = started
    .map((c, i) => {
      const next = started[i + 1]?.startDate ?? null;
      const closed =
        c.endDate !== null && c.endDate < asOf
          ? c.endDate
          : next && addDays(next, -1);
      return { ...c, closed };
    })
    .filter((c) => {
      // One nothing closed is taken as running for as long as a cycle can
      // last, so a diary given up years ago does not reach into every window.
      const lastDay = c.closed ?? addDays(c.startDate, HARD_CYCLE_MAX - 1);
      return lastDay >= from;
    });

  if (cycles.length === 0) {
    // A pregnancy with no logged cycle is still the section's content.
    return pregnancy
      ? {
          lastPeriodStart: null,
          recentCycles: [],
          observedCycleCount: 0,
          averageCycleLengthDays: null,
          cycleLengthVariabilityDays: null,
          averagePeriodLengthDays: null,
          currentPhase: null,
          pregnancy,
        }
      : null;
  }

  // Observed length: prefer the stored lengthDays, else the days up to the
  // next cycle's start (the canonical start→next-start definition).
  const observed: CycleExportCycle[] = cycles.map((c) => ({
    startDate: c.startDate,
    lengthDays: c.closed
      ? (c.lengthDays ?? dayDiff(c.closed, c.startDate) + 1)
      : null,
    periodLengthDays:
      c.periodEndDate !== null && c.periodEndDate <= asOf
        ? dayDiff(c.periodEndDate, c.startDate) + 1
        : null,
  }));

  const lengths = observed
    .map((c) => c.lengthDays)
    .filter((n): n is number => n !== null && n > 0);
  const periodLengths = observed
    .map((c) => c.periodLengthDays)
    .filter((n): n is number => n !== null && n > 0);

  const averageCycleLengthDays =
    lengths.length >= 1 ? Math.round(median(lengths) * 10) / 10 : null;
  const cycleLengthVariabilityDays =
    lengths.length >= 2
      ? Math.round(mad(lengths, median(lengths)) * 10) / 10
      : null;
  const averagePeriodLengthDays =
    periodLengths.length >= 1
      ? Math.round(median(periodLengths) * 10) / 10
      : null;

  // Current phase: against the newest cycle that had begun by `asOf`, which is
  // the one that holds that day.
  let currentPhase: CyclePhase | null = null;
  const last = cycles[cycles.length - 1];
  if (!pregnancyRead?.heldOnAsOf) {
    // An open cycle's nextStart is unknown; estimate it from the median
    // length so the phase math has a window.
    const estLength = averageCycleLengthDays ?? POPULATION_DEFAULT_CYCLE;
    const nextStart = last.endDate
      ? addDays(last.endDate, 1)
      : addDays(last.startDate, Math.round(estLength));
    const { phase } = phaseForDay(asOf, {
      startDate: last.startDate,
      nextStart,
      ovulationDate: last.ovulationDate,
      periodLength: observed[observed.length - 1].periodLengthDays,
      lutealLength: LUTEAL_DEFAULT,
    });
    currentPhase = phase;
  }

  return {
    lastPeriodStart: last.startDate,
    recentCycles: observed.slice(-RECENT_CYCLES_CAP).reverse(),
    observedCycleCount: observed.length,
    averageCycleLengthDays,
    cycleLengthVariabilityDays,
    averagePeriodLengthDays,
    currentPhase,
    pregnancy,
  };
}
