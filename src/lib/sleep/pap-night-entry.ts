/**
 * One sleep apnea night typed in as one entry: which stored values it opens
 * with, how a field reads, and the rows a save sends.
 *
 * Only what the person changed is sent. A field left as it opened, or
 * cleared, is not part of the request, so the value a script or a file
 * delivered stays that source's own and nothing is deleted from here.
 *
 * Pure, so the write path can be pinned without rendering the form.
 */
import type { Locale } from "@/lib/i18n/config";
import {
  entryValueToCanonical,
  formatDecimalEntry,
  parseEntryOfType,
} from "@/lib/measurements/entry-units";
import {
  parseDurationEntry,
  splitDurationMinutes,
} from "@/lib/measurements/parse-duration";
import { validateMeasurementRange } from "@/lib/measurements/value-ranges";
import { PAP_TYPES } from "@/lib/sleep/pap-nights";
import { formatInUserTz, userDayKey } from "@/lib/tz/format";
import { instantFromField } from "@/lib/tz/instant-field";
import { readingDayKey } from "@/lib/tz/reading-zone";

export type PapType = (typeof PAP_TYPES)[number];

/** The name of the four together: the form and its receipt. */
export const PAP_NIGHT_LABEL_KEY = "reportSelection.groupSleepApnea";

/** A stored figure as the measurement list answers it. */
export interface StoredPapReading {
  type: string;
  value: number;
  source: string;
  measuredAt: string;
  timeZone?: string | null;
}

export type StoredPapNight = Partial<Record<PapType, StoredPapReading>>;

/** What was typed, by type; a type that is absent was not touched. */
export type PapNightDraft = Partial<Record<PapType, string>>;

export type PapFieldProblem = "duration" | "tooLong" | "number" | "range";

export interface PapNightRow {
  type: PapType;
  value: number;
  measuredAt: string;
}

/**
 * The night of `date` among `rows`, one reading per type. The typed value
 * comes first, as it does in the default source order; otherwise the latest.
 */
export function storedPapNight(
  rows: readonly StoredPapReading[],
  date: string,
  timeZone: string,
): StoredPapNight {
  const night: StoredPapNight = {};
  for (const type of PAP_TYPES) {
    const [first] = rows
      .filter(
        (row) =>
          row.type === type &&
          readingDayKey(new Date(row.measuredAt), row.timeZone, timeZone) ===
            date,
      )
      .sort(
        (a, b) =>
          Number(b.source === "MANUAL") - Number(a.source === "MANUAL") ||
          Date.parse(b.measuredAt) - Date.parse(a.measuredAt),
      );
    if (first) night[type] = first;
  }
  return night;
}

/** The text a field opens with: the use as "7:12", the rest as a decimal. */
export function papSeedText(
  type: PapType,
  value: number | undefined,
  locale: Locale,
): string {
  if (value === undefined) return "";
  if (type !== "PAP_USAGE") return formatDecimalEntry(value, locale);
  const { hours, minutes } = splitDurationMinutes(value);
  return `${hours}:${String(minutes).padStart(2, "0")}`;
}

/** A typed value in the unit it is stored in, or what is wrong with it. */
export function readPapField(
  type: PapType,
  raw: string,
  locale: Locale,
): { value: number } | { problem: PapFieldProblem } {
  let value: number;
  if (type === "PAP_USAGE") {
    const read = parseDurationEntry(raw, "h");
    if (!read.ok) {
      return { problem: read.reason === "tooLong" ? "tooLong" : "duration" };
    }
    value = entryValueToCanonical(type, read.value);
  } else {
    const read = parseEntryOfType(type, raw, locale);
    if (read === null) return { problem: "number" };
    value = read;
  }
  return validateMeasurementRange(type, value) === null
    ? { value }
    : { problem: "range" };
}

/**
 * The instant a figure is saved at. A value already on this night keeps its
 * own, so it is found again as the same night whatever zone it was filed in;
 * a new one joins the others of the night, or takes the time of day of now.
 */
function papNightInstant(
  type: PapType,
  night: StoredPapNight,
  date: string,
  timeZone: string,
  now: Date,
): string | null {
  const own = night[type];
  if (own) return own.measuredAt;
  const beside = PAP_TYPES.map((other) => night[other]).find(
    (row) => row && userDayKey(new Date(row.measuredAt), timeZone) === date,
  );
  if (beside) return beside.measuredAt;
  const [today, time] = formatInUserTz(now, timeZone, "datetime").split(" ");
  if (today === date) return now.toISOString();
  return instantFromField(`${date}T${time}`, timeZone);
}

/** The rows a save sends, and the fields that do not read. */
export function readPapNight(input: {
  draft: PapNightDraft;
  night: StoredPapNight;
  date: string;
  timeZone: string;
  locale: Locale;
  now?: Date;
}): {
  rows: PapNightRow[];
  problems: Partial<Record<PapType, PapFieldProblem>>;
} {
  const { draft, night, date, timeZone, locale, now = new Date() } = input;
  const rows: PapNightRow[] = [];
  const problems: Partial<Record<PapType, PapFieldProblem>> = {};
  for (const type of PAP_TYPES) {
    const raw = draft[type]?.trim() ?? "";
    const stored = night[type];
    if (raw === "" || raw === papSeedText(type, stored?.value, locale)) {
      continue;
    }
    const read = readPapField(type, raw, locale);
    if ("problem" in read) {
      problems[type] = read.problem;
      continue;
    }
    if (read.value === stored?.value) continue;
    const measuredAt = papNightInstant(type, night, date, timeZone, now);
    if (measuredAt) rows.push({ type, value: read.value, measuredAt });
  }
  return { rows, problems };
}
