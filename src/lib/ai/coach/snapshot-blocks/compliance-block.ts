/**
 * Medication-compliance block for the Coach snapshot.
 *
 * Medication compliance lives outside the structured features — the
 * legacy Coach surface labelled it as "general" provenance only.
 * v1.4.20.1 shipped a per-day adherence row; v1.16.9 derives it from
 * the band-engine LEDGER (the same expansion the compliance % and the
 * dose-history view consume): a slot counts against the rate only once
 * it is genuinely missed, a pending/upcoming slot never reads as "not
 * taken", deliberate skips and ad-hoc takes stay out of the
 * denominator, and cross-source duplicate rows collapse onto one slot.
 *
 * Split out of `snapshot.ts`; the builder passes the medication rows it
 * already read plus the shared accumulators, so the emitted shape and
 * ordering are unchanged.
 */
import type { IsoWeekday } from "@/lib/week-start";
import {
  buildComplianceLedgerRows,
  buildComplianceMedicationContext,
  calculateCompliance,
  lastNonSkippedTakenAt,
  type ComplianceSchedule,
  type IntakeEvent,
} from "@/lib/analytics/compliance";
import type { DoseHistoryRow } from "@/lib/medications/scheduling/dose-history";
import { courseStatusAt } from "@/lib/medications/course-window";
import { isMedicationActiveAt } from "@/lib/medications/medication-active";
import { tzWeekday, weekKey } from "../snapshot-series";
import type { RegisterBlock } from "../series-condense";
import type { CoachProvenance } from "../types";
import type { CoachProvenanceMetric } from "../provenance-metric";
import { userDayKey } from "@/lib/tz/format";
import { sanitizeForPrompt } from "@/lib/insights/sanitize";

/** Medications listed under `takenWithoutSchedule`, most-taken first. */
const UNSCHEDULED_MEDICATION_CAP = 12;
/** The newest take dates each of them carries. */
const UNSCHEDULED_DATES_CAP = 5;

/**
 * The medication row shape the block consumes — exactly what the
 * builder's Prisma read selects, expressed through the compliance
 * engine's own parameter types so the two can never drift.
 */
type ComplianceBlockMedication = Parameters<
  typeof buildComplianceMedicationContext
>[0] & {
  /** Free text the person typed; sanitised before it enters the block. */
  name?: string;
  asNeeded?: boolean;
  /** False once the medication was stopped; absent reads as active. */
  active?: boolean;
  schedules: ComplianceSchedule[];
  intakeEvents: IntakeEvent[];
};

/**
 * One medication taken against no schedule: how often, and when. `plan` says
 * why it has no schedule, because the two cases read differently: the person
 * marked it as taken as needed, or it is a scheduled medication whose plan was
 * never set up in HealthLog (a medication mirrored from Apple Health arrives
 * without one, since HealthKit does not share it). Only the first is "as
 * needed"; the second has a plan the record does not hold, so its adherence
 * cannot be measured (#1865).
 */
interface UnscheduledTakes {
  medication: string;
  plan: "as_needed" | "no_schedule_set_up";
  /** 0 for a current medication not taken in the window. */
  takes: number;
  /** First and last take in the window; null with none. */
  firstDate: string | null;
  lastDate: string | null;
  /** The newest take dates, oldest first. */
  lastDates: string[];
}

/** The day of every take in the window, oldest first; a skip is no take. */
function takenDays(
  events: readonly IntakeEvent[],
  cutoff: Date,
  now: Date,
  userTz: string,
): string[] {
  return events
    .filter(
      (e) =>
        !e.skipped &&
        e.takenAt != null &&
        e.takenAt >= cutoff &&
        e.takenAt <= now,
    )
    .map((e) => userDayKey(e.takenAt as Date, userTz))
    .sort();
}

/**
 * The takes of medications that expect no dose (as needed, or carrying no
 * schedule). They have no adherence rate, and until they were listed here
 * they built no block at all: someone who only logs a supplement when they
 * take it asked how often that was and the Coach had nothing to read.
 * Counts and dates only; a skipped or never-taken row is not a take.
 *
 * A current medication not taken in the window is listed too, with no takes.
 * Leaving it out made the Coach deny a medication the person had just added
 * (one mirrored from Apple Health arrives with no schedule and often no
 * intake yet), and with no other medication there was no block at all.
 * Sorted by takes, so the cap drops the untaken ones first. A stopped
 * medication (paused, or its course over: `isMedicationActiveAt`) with no
 * take in the window stays out.
 */
function unscheduledTakes(
  meds: readonly ComplianceBlockMedication[],
  cutoff: Date,
  now: Date,
  userTz: string,
): UnscheduledTakes[] {
  const out: UnscheduledTakes[] = [];
  for (const med of meds) {
    if (!med.asNeeded && med.schedules.length > 0) continue;
    const days = takenDays(med.intakeEvents, cutoff, now, userTz);
    if (
      days.length === 0 &&
      !isMedicationActiveAt(
        { ...med, active: med.active !== false },
        now,
        userTz,
      )
    ) {
      continue;
    }
    out.push({
      medication: sanitizeForPrompt(med.name ?? "", 80),
      plan: med.asNeeded ? "as_needed" : "no_schedule_set_up",
      takes: days.length,
      firstDate: days[0] ?? null,
      lastDate: days[days.length - 1] ?? null,
      lastDates: days.slice(-UNSCHEDULED_DATES_CAP),
    });
  }
  return out
    .sort(
      (a, b) =>
        b.takes - a.takes || a.medication.localeCompare(b.medication, "en"),
    )
    .slice(0, UNSCHEDULED_MEDICATION_CAP);
}

/**
 * One medication with a schedule: its own adherence and the days it covers.
 * The block used to carry only the pooled rate and a cross-medication
 * timeline, so a medication that gained a schedule left the list of named
 * medications and nothing named it again: the Coach quoted a rate it could
 * not attach to anything and denied the medication existed (#1864). Every
 * scheduled medication is named here, once, whether or not a dose was due
 * yet.
 */
interface ScheduledAdherence {
  medication: string;
  plan: "scheduled";
  /** Integer 0-100, the card's figure; null while no dose was due yet. */
  rate: number | null;
  taken: number;
  missed: number;
  /** Every dose taken in the window, before the schedule existed too. */
  takes: number;
  /** First and last day with a due dose in the window; null with none. */
  from: string | null;
  to: string | null;
}

/** Medications listed under `scheduled`, by name. */
const SCHEDULED_MEDICATION_CAP = 12;

interface ComplianceBlockContext {
  complianceMeds: ComplianceBlockMedication[];
  userTz: string;
  /** First day of the week (`loadUserWeekStart`). */
  weekStart: IsoWeekday;
  cutoff: Date;
  recentCutoff: Date;
  now: Date;
  snapshot: Record<string, unknown>;
  metrics: Set<CoachProvenanceMetric>;
  counts: NonNullable<CoachProvenance["counts"]>;
  registerBlock: RegisterBlock;
}

function courseSummary(
  meds: readonly ComplianceBlockMedication[],
  now: Date,
  userTz: string,
): { courses?: { takenInCourses: number; noCourseRunning: number } } {
  const several = meds.filter((m) => (m.courses?.length ?? 0) >= 2);
  if (several.length === 0) return {};
  const idle = several.filter((m) =>
    (m.courses ?? []).every(
      (c) => courseStatusAt(c, now, userTz) !== "CURRENT",
    ),
  ).length;
  return {
    courses: { takenInCourses: several.length, noCourseRunning: idle },
  };
}

/** Taken (on time or late) or genuinely missed: the rows a rate counts. */
function isCountable(r: DoseHistoryRow): boolean {
  return (
    r.status === "taken_on_time" ||
    r.status === "taken_late" ||
    r.status === "missed"
  );
}

export function buildComplianceBlock(
  ctx: Readonly<ComplianceBlockContext>,
): void {
  const {
    complianceMeds,
    userTz,
    weekStart,
    cutoff,
    recentCutoff,
    now,
    snapshot,
    metrics,
    counts,
    registerBlock,
  } = ctx;
  const ledgerRows: DoseHistoryRow[] = [];
  // v1.17 — the coach's headline adherence figure routes through the
  // SAME `calculateCompliance(...).rate` ledger authority the medication
  // card shows (the ledger path, `medicationContext` supplied), so the
  // coach can never quote a denominator the card doesn't use. Per
  // medication we take the ledger numerator (on-time + late takes) and
  // denominator (taken + missed) and pool them across the user's
  // scheduled medications: for a single medication the headline equals
  // that med's card rate exactly; for several it is the dose-weighted
  // overall adherence (the same pooling the cross-med timeline below
  // already uses), never a per-day / per-week denominator of its own.
  let complianceTaken = 0;
  let complianceDenominator = 0;
  const windowDaysForRate = Math.max(
    1,
    Math.round((now.getTime() - cutoff.getTime()) / (24 * 60 * 60 * 1000)),
  );
  const scheduled: ScheduledAdherence[] = [];
  for (const med of complianceMeds) {
    if (med.asNeeded || med.schedules.length === 0) continue;
    const medCtx = buildComplianceMedicationContext(
      med,
      lastNonSkippedTakenAt(med.intakeEvents),
      userTz,
    );
    const medRows = buildComplianceLedgerRows(
      med.intakeEvents,
      med.schedules,
      medCtx,
      cutoff,
      now,
      now,
    );
    ledgerRows.push(...medRows);
    // The card's rate IS `calculateCompliance(...).rate` over the ledger;
    // aggregate the same taken / (taken + missed) counts here so the
    // coach's single headline % equals what the card renders.
    const result = calculateCompliance(
      med.intakeEvents,
      med.schedules,
      windowDaysForRate,
      med.createdAt,
      { now, medicationContext: medCtx },
    );
    complianceTaken += result.taken;
    complianceDenominator += result.taken + result.missed;
    const dueDays = medRows
      .filter((r) => isCountable(r))
      .map((r) => userDayKey(r.at, userTz))
      .sort();
    const due = result.taken + result.missed;
    scheduled.push({
      medication: sanitizeForPrompt(med.name ?? "", 80),
      plan: "scheduled",
      rate: due > 0 ? Math.round((result.taken / due) * 100) : null,
      taken: result.taken,
      missed: result.missed,
      takes: takenDays(med.intakeEvents, cutoff, now, userTz).length,
      from: dueDays[0] ?? null,
      to: dueDays[dueDays.length - 1] ?? null,
    });
  }
  scheduled.sort((a, b) => a.medication.localeCompare(b.medication, "en"));
  const named =
    scheduled.length > 0
      ? { scheduled: scheduled.slice(0, SCHEDULED_MEDICATION_CAP) }
      : {};
  // Countable rows: taken (on-time or late) or genuinely missed. The
  // pending / upcoming / skipped / ad-hoc rows carry no adherence signal.
  const countable = ledgerRows.filter(isCountable);
  const unscheduled = unscheduledTakes(complianceMeds, cutoff, now, userTz);
  const withoutSchedule =
    unscheduled.length > 0 ? { takenWithoutSchedule: unscheduled } : {};
  if (
    countable.length === 0 &&
    (unscheduled.length > 0 || scheduled.length > 0)
  ) {
    // Nothing due yet to measure against: no rate and no timeline, only the
    // medications by name and what was taken.
    snapshot.compliance = { rate: null, ...named, ...withoutSchedule };
    metrics.add("compliance");
    counts.compliance = unscheduled.reduce((sum, m) => sum + m.takes, 0);
    registerBlock("compliance", "compliance");
    return;
  }
  if (countable.length > 0) {
    const recent = countable.filter((r) => r.at >= recentCutoff);
    const olderRows = countable.filter((r) => r.at < recentCutoff);
    const isTaken = (r: DoseHistoryRow) =>
      r.status === "taken_on_time" || r.status === "taken_late";
    const recentByDay = new Map<
      string,
      { date: Date; total: number; taken: number }
    >();
    for (const r of recent) {
      const key = userDayKey(r.at, userTz);
      const e = recentByDay.get(key) ?? {
        date: r.at,
        total: 0,
        taken: 0,
      };
      e.total += 1;
      if (isTaken(r)) e.taken += 1;
      recentByDay.set(key, e);
    }
    const recentRows = Array.from(recentByDay.entries())
      .map(([date, info]) => ({
        date,
        weekday: tzWeekday(info.date, userTz),
        rate: Math.round((info.taken / info.total) * 100) / 100,
        taken: info.taken,
        total: info.total,
      }))
      .sort((a, b) => a.date.localeCompare(b.date));
    const olderByWeek = new Map<string, { taken: number; total: number }>();
    for (const r of olderRows) {
      const key = weekKey(r.at, userTz, weekStart);
      const e = olderByWeek.get(key) ?? { taken: 0, total: 0 };
      e.total += 1;
      if (isTaken(r)) e.taken += 1;
      olderByWeek.set(key, e);
    }
    const weeklyRows = Array.from(olderByWeek.entries())
      .map(([weekISO, v]) => ({
        weekISO,
        rate: v.total > 0 ? Math.round((v.taken / v.total) * 100) / 100 : 0,
        taken: v.taken,
        total: v.total,
      }))
      .sort((a, b) => a.weekISO.localeCompare(b.weekISO));
    snapshot.compliance = {
      // v1.17 — headline adherence % from the SAME ledger authority
      // (`calculateCompliance(...).rate`) the medication card shows: the
      // dose-weighted pool of taken / (taken + missed) across the user's
      // scheduled medications, so the coach quotes the card's figure
      // (single med) or its honest overall adherence (several meds) rather
      // than a per-day / per-week rate built off a different denominator.
      // Integer 0-100 to match the card's rounding; null when no scheduled
      // medication has any countable dose in the window.
      rate:
        complianceDenominator > 0
          ? Math.round((complianceTaken / complianceDenominator) * 100)
          : null,
      timeline: { recent: recentRows, weekly: weeklyRows },
      // v1.40 (#1024) — how many medications are taken in separate courses,
      // and how many of those have no course running today. Their days
      // between courses expect no dose, so a quiet stretch there is not a
      // lapse; the rate above already leaves those days out.
      ...courseSummary(complianceMeds, now, userTz),
      ...named,
      ...withoutSchedule,
    };
    metrics.add("compliance");
    counts.compliance = countable.length;
    registerBlock("compliance", "compliance", () => {
      // Every day's rate over the whole window, as the recent rows state it.
      const byDay = new Map<string, { taken: number; total: number }>();
      for (const r of countable) {
        const key = userDayKey(r.at, userTz);
        const e = byDay.get(key) ?? { taken: 0, total: 0 };
        e.total += 1;
        if (isTaken(r)) e.taken += 1;
        byDay.set(key, e);
      }
      return {
        value: Array.from(byDay.entries()).map(([date, e]) => ({
          date,
          value: Math.round((e.taken / e.total) * 100) / 100,
        })),
      };
    });
  }
}
