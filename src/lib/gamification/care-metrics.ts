/**
 * v1.16.1 — care-routine metrics for the achievement route.
 *
 * Pure helpers over typed rows (no prisma import) so the unit tests can
 * drive synthetic data, mirroring `expansion-metrics.ts`. Two metrics
 * live here:
 *
 *   - `missFreeDayStreak` — consecutive Berlin-local days on which every
 *     resolved dose landed without an auto-miss. A day qualifies when it
 *     carries at least one RESOLVED slot (taken or deliberately skipped)
 *     and zero `autoMissed` rows; a day whose slots are all still
 *     pending is not counted yet (today, typically) but simply stays out
 *     of the series — the historical streak up to yesterday is what the
 *     badge measures. Deliberate skips do not break the run: the
 *     compliance engine treats them as a planned break, and "no missed
 *     dose" is about forgetting, not pausing. Calendar-gap semantics
 *     match the existing day-streak badges (a weekly-only cadence will
 *     not build this streak — same trade-off `onTimePerfectDayStreak`
 *     makes).
 *
 *   - `measurementConsistencyWeeks` — longest run of consecutive
 *     ISO-style (Monday-anchored) weeks each carrying at least
 *     `minDaysPerWeek` distinct active measurement days. Rewards the
 *     boring, clinically useful habit of measuring most days of the
 *     week, week after week, without demanding a perfect daily streak.
 *
 *   - `selfContextCompleteCount` — whether every self-report field of the
 *     health profile is filled in (presence only, nothing is decrypted).
 */
import { type IsoWeekday, weekStartOfDateKey } from "@/lib/week-start";
import {
  buildComplianceLedgerRows,
  buildComplianceMedicationContext,
  dailyComplianceRatesFromLedger,
  lastNonSkippedTakenAt,
  type ComplianceSchedule,
  type IntakeEvent,
} from "@/lib/analytics/compliance";
import type { DoseHistoryRow } from "@/lib/medications/scheduling/dose-history";
import { DEFAULT_TIMEZONE, userDayKey } from "@/lib/tz/format";
import { dayKeyToSerial, serialToDayKey } from "./achievement-day-series";

export interface CareIntakeEventRecord {
  scheduledFor: Date;
  takenAt: Date | null;
  skipped: boolean;
  autoMissed: boolean;
}

/**
 * Qualifying day keys for the miss-free streak, sorted ascending.
 * Feed the result to `calculateLongestStreak` /
 * `findStreakCompletionDate` like every other day series.
 *
 * `tz` defaults to `DEFAULT_TIMEZONE` ("Europe/Berlin") so every existing
 * caller/fixture that never set one keeps its prior behaviour byte-for-
 * byte (DATAINT M4) — the achievements builder now threads the badge
 * owner's real `User.timezone` in.
 */
export function getMissFreeDayKeys(
  events: CareIntakeEventRecord[],
  tz: string = DEFAULT_TIMEZONE,
): string[] {
  const byDay = new Map<string, { resolved: number; missed: number }>();
  for (const event of events) {
    const dayKey = userDayKey(event.scheduledFor, tz);
    const bucket = byDay.get(dayKey) ?? { resolved: 0, missed: 0 };
    // A recorded outcome answers the dose even if the auto-miss stamp is
    // still on the row; only an unanswered auto-missed dose is a miss.
    if (event.takenAt !== null || event.skipped) {
      bucket.resolved += 1;
    } else if (event.autoMissed) {
      bucket.missed += 1;
    }
    byDay.set(dayKey, bucket);
  }
  const qualifying: string[] = [];
  for (const [dayKey, bucket] of byDay) {
    if (bucket.missed === 0 && bucket.resolved > 0) {
      qualifying.push(dayKey);
    }
  }
  return qualifying.sort();
}

export interface WeeklyConsistencyResult {
  /** Longest run of consecutive qualifying weeks. */
  longestRunWeeks: number;
  /**
   * Day key on which the first run of `targetWeeks` consecutive
   * qualifying weeks was completed — the `minDaysPerWeek`-th active day
   * of that run's final week. `null` while no run has reached the
   * target. Drives the achievement's `completedAt`.
   */
  completionDayKey: string | null;
}

/**
 * Fold distinct active day keys into the weekly-consistency metric: a
 * week qualifies with ≥ `minDaysPerWeek` distinct active days; runs are
 * consecutive weeks. Weeks start on the account's first day of the week
 * (#1809). Nothing week-keyed is stored: an unlock is kept by
 * `(userId, achievementId)` alone, so a changed week start moves the
 * progress, never an earned badge.
 */
export function getWeeklyConsistency(
  dayKeys: string[],
  minDaysPerWeek: number,
  targetWeeks: number,
  weekStart: IsoWeekday,
): WeeklyConsistencyResult {
  const uniqueDays = [...new Set(dayKeys)].sort();
  const daysByWeek = new Map<number, string[]>();
  for (const dayKey of uniqueDays) {
    // Week starts lie seven days apart, so serial ÷ 7 numbers the weeks.
    const start = dayKeyToSerial(weekStartOfDateKey(dayKey, weekStart));
    const week = Math.floor(start / 7);
    const list = daysByWeek.get(week) ?? [];
    list.push(dayKey);
    daysByWeek.set(week, list);
  }

  const qualifyingWeeks = [...daysByWeek.entries()]
    .filter(([, days]) => days.length >= minDaysPerWeek)
    .map(([week]) => week)
    .sort((a, b) => a - b);

  let longestRunWeeks = 0;
  let completionDayKey: string | null = null;
  let run = 0;
  for (let i = 0; i < qualifyingWeeks.length; i++) {
    run =
      i > 0 && qualifyingWeeks[i] - qualifyingWeeks[i - 1] === 1 ? run + 1 : 1;
    longestRunWeeks = Math.max(longestRunWeeks, run);
    if (run === targetWeeks && completionDayKey === null) {
      // The run reached the target the moment this week qualified —
      // i.e. on its minDaysPerWeek-th active day.
      const weekDays = daysByWeek.get(qualifyingWeeks[i]) ?? [];
      completionDayKey = weekDays[minDaysPerWeek - 1] ?? null;
    }
  }

  return { longestRunWeeks, completionDayKey };
}

/** The health-profile fields the self-report badge reads, as ciphertext. */
export interface SelfContextFields {
  aboutMeEncrypted: unknown;
  conditionsEncrypted: unknown;
  allergiesEncrypted: unknown;
  coachFocusEncrypted: unknown;
}

/** Every self-report field is filled in. Presence only; nothing is decrypted. */
export function isSelfContextComplete(
  profile: SelfContextFields | null,
): boolean {
  return (
    profile !== null &&
    profile.aboutMeEncrypted !== null &&
    profile.conditionsEncrypted !== null &&
    profile.allergiesEncrypted !== null &&
    profile.coachFocusEncrypted !== null
  );
}

/** A medication as the 30-day adherence badge reads it. */
export type ComplianceBadgeMedication = Parameters<
  typeof buildComplianceMedicationContext
>[0] & { id: string; schedules: ComplianceSchedule[] };

/**
 * Day keys on which the trailing 30-day adherence reaches 80 %, sorted
 * ascending. The rate is the card's: each medication's compliance ledger,
 * taken over taken plus missed, so a dose that was due and never recorded
 * counts against it and a deliberate skip counts for neither side. Only a
 * day with a full 30-day window inside `[startDate, endDate]` and at least
 * one countable dose in it qualifies.
 */
export function getCompliance80DayKeys(
  medications: ComplianceBadgeMedication[],
  events: Array<IntakeEvent & { medicationId: string }>,
  startDate: Date,
  endDate: Date,
  tz: string,
  windowDays = 30,
): string[] {
  const rows: DoseHistoryRow[] = [];
  for (const medication of medications) {
    if (medication.schedules.length === 0) continue;
    const own = events.filter((e) => e.medicationId === medication.id);
    const ctx = buildComplianceMedicationContext(
      medication,
      lastNonSkippedTakenAt(own),
      tz,
    );
    rows.push(
      ...buildComplianceLedgerRows(
        own,
        medication.schedules,
        ctx,
        startDate,
        endDate,
        endDate,
      ),
    );
  }

  const perDay = new Map<number, { taken: number; missed: number }>();
  for (const day of dailyComplianceRatesFromLedger(rows, tz)) {
    perDay.set(dayKeyToSerial(userDayKey(day.date, tz)), {
      taken: day.taken,
      missed: day.missed,
    });
  }

  const startSerial = dayKeyToSerial(userDayKey(startDate, tz));
  const endSerial = dayKeyToSerial(userDayKey(endDate, tz));
  let taken = 0;
  let missed = 0;
  const qualifying: string[] = [];
  for (let serial = startSerial; serial <= endSerial; serial++) {
    const add = perDay.get(serial);
    if (add) {
      taken += add.taken;
      missed += add.missed;
    }
    const drop = perDay.get(serial - windowDays);
    if (drop) {
      taken -= drop.taken;
      missed -= drop.missed;
    }
    if (serial < startSerial + windowDays - 1) continue;
    const due = taken + missed;
    if (due <= 0) continue;
    if (Math.round((taken / due) * 100) >= 80) {
      qualifying.push(serialToDayKey(serial));
    }
  }
  return qualifying;
}
