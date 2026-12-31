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
import { resolvePapNight } from "@/lib/sleep/pap-night-resolve";
import { PAP_TYPES } from "@/lib/sleep/pap-nights";
import { formatInUserTz, userDayKey } from "@/lib/tz/format";
import { instantFromField } from "@/lib/tz/instant-field";
import { readingDayKey } from "@/lib/tz/reading-zone";

export type PapType = (typeof PAP_TYPES)[number];

/** The name of the four together: the form and its receipt. */
export const PAP_NIGHT_LABEL_KEY = "reportSelection.groupSleepApnea";

/** A stored figure as the measurement list answers it. */
export interface StoredPapReading {
  id: string;
  type: string;
  value: number;
  source: string;
  measuredAt: string;
  timeZone?: string | null;
  externalId?: string | null;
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

/** The stored figures around a date, and which source counts first. */
export interface PapNightRead {
  rows: readonly StoredPapReading[];
  sourceOrder: readonly string[];
}

/**
 * The night of `date` among `rows`, one reading per type. The typed value
 * comes first, because it is the one a save replaces; of the others the one
 * the person's source order puts first, as on every page.
 */
export function storedPapNight(
  { rows, sourceOrder }: PapNightRead,
  date: string,
  timeZone: string,
): StoredPapNight {
  const rank = (source: string) => {
    if (source === "MANUAL") return -1;
    const at = sourceOrder.indexOf(source);
    return at < 0 ? sourceOrder.length : at;
  };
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
          rank(a.source) - rank(b.source) ||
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
 * The instant a figure is saved at, checked against the server's own rule
 * (`resolvePapNight`): the figure has to land on the picked date, on the value
 * shown for it or on none. A value on this night offers its own instant, then
 * the other figures of the night theirs, then the time of day of now. After a
 * journey that can lie on the neighbouring night of the old zone; the day's
 * other half hours are tried then, first those that are this date in every
 * zone stored nearby. Right after a journey east none may be left: then the
 * date of the stored night a figure would meet.
 */
function papNightInstant(
  type: PapType,
  night: StoredPapNight,
  { rows }: PapNightRead,
  date: string,
  timeZone: string,
  now: Date,
): { measuredAt: string } | { meets: string } {
  const own = night[type];
  const replaced = own?.source === "MANUAL" ? own : null;
  const nights = rows.map((row) => ({
    id: row.id,
    type: row.type,
    source: row.source,
    measuredAt: new Date(row.measuredAt),
    timeZone: row.timeZone ?? null,
    externalId: row.externalId ?? null,
    deletedAt: null,
  }));
  const target = (measuredAt: Date) =>
    resolvePapNight(nights, { type, source: "MANUAL", measuredAt }, timeZone);
  const landsHere = (at: Date) => {
    const to = target(at);
    return (
      (to.stored?.id ?? null) === (replaced?.id ?? null) &&
      userDayKey(at, to.timeZone) === date
    );
  };

  const [today, time] = formatInUserTz(now, timeZone, "datetime").split(" ");
  const wallClock = (clock: string) =>
    instantFromField(`${date}T${clock}`, timeZone);
  const known = [own, ...PAP_TYPES.map((other) => night[other])].flatMap(
    (row) => (row ? [new Date(row.measuredAt)] : []),
  );
  const onTheDay = [
    today === date ? now.toISOString() : wallClock(time),
    ...HALF_HOURS.map(wallClock),
  ].flatMap((iso) => (iso && Date.parse(iso) <= +now ? [new Date(iso)] : []));
  const zones = new Set(nights.map((row) => row.timeZone ?? timeZone));
  const sameDateEverywhere = (at: Date) =>
    [...zones].every((zone) => userDayKey(at, zone) === date);
  const at = [
    ...known,
    ...onTheDay.filter(sameDateEverywhere),
    ...onTheDay,
  ].find(landsHere);
  if (at) return { measuredAt: at.toISOString() };
  const [first = now] = onTheDay;
  return { meets: userDayKey(first, target(first).timeZone) };
}

/** Every half hour of a day, from seven in the morning on. */
const HALF_HOURS = Array.from({ length: 48 }, (_, i) => {
  const minutes = (7 * 60 + i * 30) % (24 * 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
});

/**
 * The rows a save sends, the fields that do not read, and the date of a
 * stored night a figure would meet instead of its own.
 */
export function readPapNight(input: {
  draft: PapNightDraft;
  stored: PapNightRead;
  date: string;
  timeZone: string;
  locale: Locale;
  now?: Date;
}): {
  rows: PapNightRow[];
  problems: Partial<Record<PapType, PapFieldProblem>>;
  meets: string | null;
} {
  const { draft, date, timeZone, locale, now = new Date() } = input;
  const night = storedPapNight(input.stored, date, timeZone);
  const rows: PapNightRow[] = [];
  const problems: Partial<Record<PapType, PapFieldProblem>> = {};
  let meets: string | null = null;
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
    const placed = papNightInstant(
      type,
      night,
      input.stored,
      date,
      timeZone,
      now,
    );
    if ("meets" in placed) meets = placed.meets;
    else rows.push({ type, value: read.value, ...placed });
  }
  return { rows, problems, meets };
}
