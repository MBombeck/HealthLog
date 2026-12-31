/**
 * Whether a medication is being taken, as every MCP read that names one says
 * it. `search`, `fetch`, the medication resources and the links beside a
 * record listed a course that ended years ago like one running today, and a
 * client that reads nothing else then counted it among the current ones.
 *
 * The rule is the app's (`medication-active.ts`, `course-window.ts`); this only
 * puts its answer into words. An ended course is ended whatever its switch
 * says, and a switched-off one is paused whether or not the day was recorded.
 */
import { prisma } from "@/lib/db";
import {
  MEDICATION_WINDOW_SELECT,
  courseStatusAt,
  dayKeyOfDate,
} from "@/lib/medications/course-window";
import { isMedicationActiveAt } from "@/lib/medications/medication-active";
import { userDayKey } from "@/lib/tz/format";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import { NOT_MERGED_AWAY } from "@/lib/medications/merge/not-merged";

/** The columns the status is read from. */
export const MEDICATION_STATUS_SELECT = {
  active: true,
  pausedAt: true,
  ...MEDICATION_WINDOW_SELECT,
} as const;

export interface MedicationStatusRow {
  active: boolean;
  pausedAt: Date | null;
  startsOn: Date | null;
  endsOn: Date | null;
  endedAt: Date | null;
}

export interface MedicationStatus {
  status: "current" | "planned" | "paused" | "ended";
  /** "ended 2024-05-01", "paused since 2026-01-02"; null while current. */
  words: string | null;
}

export function medicationStatusAt(
  medication: MedicationStatusRow,
  timezone: string,
  now: Date = new Date(),
): MedicationStatus {
  const courseStatus = courseStatusAt(medication, now, timezone);
  if (courseStatus === "ENDED") {
    const { endsOn, endedAt } = medication;
    const day = endsOn
      ? dayKeyOfDate(endsOn)
      : endedAt
        ? userDayKey(endedAt, timezone)
        : null;
    return { status: "ended", words: day ? `ended ${day}` : "ended" };
  }
  if (!isMedicationActiveAt(medication, now, timezone)) {
    const { pausedAt } = medication;
    return {
      status: "paused",
      words: pausedAt
        ? `paused since ${userDayKey(pausedAt, timezone)}`
        : "paused",
    };
  }
  if (courseStatus === "UPCOMING" && medication.startsOn) {
    return {
      status: "planned",
      words: `starts ${dayKeyOfDate(medication.startsOn)}`,
    };
  }
  return { status: "current", words: null };
}

/** A medication's label with its status behind it, unless it is current. */
export function withMedicationStatus(
  label: string,
  { words }: MedicationStatus,
): string {
  return words ? `${label} (${words})` : label;
}

/** The status of each of the account's medications named by id. */
export async function medicationStatusById(
  userId: string,
  ids: readonly string[],
): Promise<Map<string, MedicationStatus>> {
  if (ids.length === 0) return new Map();
  const [timezone, rows] = await Promise.all([
    resolveUserTimezone(userId),
    prisma.medication.findMany({
      where: { userId, id: { in: [...ids] }, ...NOT_MERGED_AWAY },
      select: { id: true, ...MEDICATION_STATUS_SELECT },
    }),
  ]);
  const now = new Date();
  return new Map(
    rows.map((row) => [row.id, medicationStatusAt(row, timezone, now)]),
  );
}
