/**
 * v1.16.1 — care-routine metrics for the achievement route.
 *
 * Pure helpers over typed rows (no prisma import) so the unit tests can
 * drive synthetic data, mirroring `expansion-metrics.ts`:
 *
 *   - the dose days, read from the ledger the medication card reads: days
 *     on which every dose was taken on time, days without a missed dose, and
 *     days that close a 30-day window of good adherence.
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
import { GOOD_ADHERENCE } from "@/lib/medications/adherence-grade";
import { userDayKey } from "@/lib/tz/format";
import { dayKeyToSerial, serialToDayKey } from "./achievement-day-series";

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

/** A medication as the dose badges read it. */
export type BadgeMedication = Parameters<
  typeof buildComplianceMedicationContext
>[0] & { id: string; schedules: ComplianceSchedule[] };

export interface DoseDays {
  /** Every dose of the day was taken inside its on-time window. */
  onTime: string[];
  /**
   * A dose was answered and none was missed. A deliberate skip does not
   * break it: the day is about forgetting, not about pausing.
   */
  missFree: string[];
  /** The trailing 30 days reach good adherence. */
  goodAdherence: string[];
}

const ADHERENCE_WINDOW_DAYS = 30;

/**
 * The dose days behind the badges, each list ascending, from one ledger per
 * medication. A dose that was due and never recorded is a missed one, and a
 * dose is on time when it was taken in its own window: the words the card
 * and the history use.
 *
 * An imported dose earns nothing but still answers its slot, so the first
 * two lists need a dose of the day recorded by the person.
 */
export function getDoseDays(input: {
  medications: readonly BadgeMedication[];
  events: ReadonlyArray<
    IntakeEvent & { medicationId: string; source?: string }
  >;
  from: Date;
  now: Date;
  tz: string;
}): DoseDays {
  const { medications, events, from, now, tz } = input;
  const byMedication = Map.groupBy(events, (e) => e.medicationId);
  const rows: DoseHistoryRow[] = medications.flatMap((medication) => {
    const own = byMedication.get(medication.id) ?? [];
    return buildComplianceLedgerRows(
      own,
      medication.schedules,
      buildComplianceMedicationContext(
        medication,
        lastNonSkippedTakenAt(own),
        tz,
      ),
      from,
      now,
      now,
    );
  });

  const recordedDays = new Set(
    events
      .filter((e) => e.source !== "IMPORT" && (e.takenAt || e.skipped))
      .map((e) => userDayKey(e.scheduledFor, tz)),
  );
  const slotsByDay = Map.groupBy(
    rows.filter((row) => row.kind === "slot"),
    (row) => userDayKey(row.at, tz),
  );
  const daysWhere = (qualifies: (statuses: string[]) => boolean) =>
    [...slotsByDay]
      .filter(
        ([day, slots]) =>
          recordedDays.has(day) && qualifies(slots.map((s) => s.status)),
      )
      .map(([day]) => day)
      .sort();

  return {
    onTime: daysWhere((s) => s.every((status) => status === "taken_on_time")),
    missFree: daysWhere(
      (s) => !s.includes("missed") && s.some((status) => status !== "upcoming"),
    ),
    goodAdherence: goodAdherenceDays(rows, from, now, tz),
  };
}

/** Only a day with a full window behind it and a decided dose qualifies. */
function goodAdherenceDays(
  rows: readonly DoseHistoryRow[],
  from: Date,
  now: Date,
  tz: string,
): string[] {
  const perDay = new Map(
    dailyComplianceRatesFromLedger(rows, tz).map((day) => [
      dayKeyToSerial(userDayKey(day.date, tz)),
      day,
    ]),
  );
  const first = dayKeyToSerial(userDayKey(from, tz));
  const last = dayKeyToSerial(userDayKey(now, tz));
  let taken = 0;
  let missed = 0;
  const qualifying: string[] = [];
  for (let serial = first; serial <= last; serial++) {
    const add = perDay.get(serial);
    const drop = perDay.get(serial - ADHERENCE_WINDOW_DAYS);
    taken += (add?.taken ?? 0) - (drop?.taken ?? 0);
    missed += (add?.missed ?? 0) - (drop?.missed ?? 0);
    const due = taken + missed;
    if (serial < first + ADHERENCE_WINDOW_DAYS - 1 || due <= 0) continue;
    if (Math.round((taken / due) * 100) >= GOOD_ADHERENCE) {
      qualifying.push(serialToDayKey(serial));
    }
  }
  return qualifying;
}
