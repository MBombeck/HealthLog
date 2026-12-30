/**
 * Reading a Daylio CSV export (#1694). Pure: no database, no clock.
 *
 * Daylio writes one row per entry under a fixed English header:
 *
 *   full_date,date,weekday,time,mood,activities,note_title,note
 *
 * `full_date` is the calendar date (`2023-01-08`), `date` and `weekday` are
 * display copies of it in the phone's language and are not read, `time` is
 * the wall-clock time (`13:12`, or `1:12 PM` on a 12-hour phone), `mood` is
 * the mood's NAME (the person can rename every mood, so it is a word rather
 * than a number), `activities` is a ` | `-separated list, and the note comes
 * as a title and a body. Exports since Daylio added scales carry a `scales`
 * column between `activities` and `note_title`, one ` | `-separated item per
 * scale: `Name: n/max` for a rating, with the step's own word beside it on a
 * worded scale (`Pain: Mild 2/5`, `Energy: High (4/5)`), `Name: n` for a
 * number and `Name: h:mm` for a duration. A `name n/max` item among the
 * activities is read as a rating too.
 *
 * The export has no row id. An entry is identified by its date and minute,
 * which is what Daylio itself shows as the entry's identity; a second entry
 * in the same minute takes a running number, in file order.
 */
import { foldLabel } from "@/lib/i18n/fold-label";

export type DaylioColumn =
  | "full_date"
  | "time"
  | "mood"
  | "activities"
  | "note_title"
  | "note"
  | "scales";

export type DaylioColumns = Partial<Record<DaylioColumn, number>>;

const KNOWN: readonly DaylioColumn[] = [
  "full_date",
  "time",
  "mood",
  "activities",
  "note_title",
  "note",
  "scales",
];

/**
 * Column positions by header name. `null` when the header is not a Daylio
 * header: the date and the mood are the two a row cannot do without.
 */
export function daylioColumns(header: string[]): DaylioColumns | null {
  const out: DaylioColumns = {};
  header.forEach((raw, i) => {
    const name = raw.replace(/^﻿/, "").trim().toLowerCase() as DaylioColumn;
    if (KNOWN.includes(name) && out[name] === undefined) out[name] = i;
  });
  return out.full_date === undefined || out.mood === undefined ? null : out;
}

/**
 * Every run of white space as one space, the ends trimmed. The patterns below
 * read this form: each of their repeats is bounded, so a cell is read in one
 * pass. Two unbounded ones side by side took the cube of its length.
 */
function oneLine(raw: string): string {
  return raw.replace(/\s+/gu, " ").trim();
}

/** `13:12`, `9:05`, `1:12 PM`, `1:12 p.m.`, `13.12` → `HH:mm`; else null. */
export function daylioTime(raw: string): string | null {
  const m = /^(\d{1,2})[:.](\d{2})(?::\d{2})? ?([ap])?\.? ?m?\.?$/i.exec(
    oneLine(raw),
  );
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  const half = m[3]?.toLowerCase();
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half === "p" ? 12 : 0);
  }
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/**
 * A scale reading. `max` is the top of a rating (`pain 8/10` → 10); a number
 * scale has none, and a duration counts minutes.
 */
export interface DaylioScale {
  name: string;
  value: number;
  kind: "rating" | "number" | "duration";
  max: number | null;
}

const VALUE = String.raw`(-?\d{1,6}(?:[.,]\d{1,3})?)`;
/** `2/5`, `Mild 2/5`, `High (4/5)`, `2/5 mild`: the step word is not read. */
const RATING = new RegExp(
  String.raw`(?:^| )\(? ?${VALUE} ?\/ ?(\d{1,4}) ?\)?(?: \D|$)`,
  "u",
);
const NUMBER = new RegExp(String.raw`^${VALUE}$`, "u");
const DURATION = /^(\d{1,3}):([0-5]\d)$/u;
/** `pain 8/10` without a colon, the shape an activity can carry. */
const BARE_RATING = new RegExp(
  String.raw`^(.{1,120}?) ?=? ${VALUE} ?\/ ?(\d{1,4})$`,
  "u",
);

const num = (raw: string) => Number(raw.replace(",", "."));

function rating(name: string, value: number, max: number): DaylioScale | null {
  if (!name || max < 1 || value < 0 || value > max) return null;
  return { name, value, kind: "rating", max };
}

/**
 * One scale item, or null when it is not one. The name is everything before
 * the first colon, so a worded step never becomes part of it: `Pain: Mild
 * 2/5` and `Pain: Strong 4/5` are both the scale `Pain`.
 */
export function parseScale(item: string): DaylioScale | null {
  const text = oneLine(item);
  const colon = text.indexOf(":");
  if (colon > 0) {
    const name = text.slice(0, colon).trim();
    const rest = text.slice(colon + 1).trim();
    if (name.length > 120) return null;
    const duration = DURATION.exec(rest);
    if (duration) {
      return {
        name,
        value: Number(duration[1]) * 60 + Number(duration[2]),
        kind: "duration",
        max: null,
      };
    }
    const plain = NUMBER.exec(rest);
    if (plain) return { name, value: num(plain[1]), kind: "number", max: null };
    const step = RATING.exec(rest);
    if (step) return rating(name, num(step[1]), Number(step[2]));
  }
  const bare = BARE_RATING.exec(text);
  return bare ? rating(bare[1].trim(), num(bare[2]), Number(bare[3])) : null;
}

/** The unit a scale's custom metric carries: `/10`, `min`, or none. */
export function scaleUnit(scale: Pick<DaylioScale, "kind" | "max">): string {
  if (scale.kind === "rating") return `/${scale.max}`;
  return scale.kind === "duration" ? "min" : "";
}

/**
 * An activity cell and a scales cell → the entry's activities (deduplicated,
 * file spelling of the first occurrence kept), its scale readings (a scale
 * named twice keeps the last value) and the items of the scales cell that
 * are not a scale. A `name n/max` item in the activity list is a scale; every
 * other activity stays an activity, whatever it reads like.
 */
export function splitDaylioItems(
  activitiesCell: string,
  scalesCell: string,
): { activities: string[]; scales: DaylioScale[]; unreadScales: string[] } {
  const activities = new Map<string, string>();
  const scales = new Map<string, DaylioScale>();
  const unreadScales: string[] = [];
  for (const item of activitiesCell.split("|")) {
    const text = item.trim();
    if (!text) continue;
    const scale = BARE_RATING.test(oneLine(text)) ? parseScale(text) : null;
    if (scale) {
      scales.set(foldLabel(scale.name), scale);
      continue;
    }
    const key = foldLabel(text);
    if (key && !activities.has(key)) activities.set(key, text);
  }
  // Daylio separates scales with ` | `. A cell without one may list them
  // with commas; a comma followed by a digit is a decimal comma.
  const items = scalesCell.includes("|")
    ? scalesCell.split("|")
    : scalesCell.split(/;|,(?!\d)/u);
  for (const item of items) {
    const text = item.trim();
    if (!text) continue;
    const scale = parseScale(text);
    if (scale) scales.set(foldLabel(scale.name), scale);
    else unreadScales.push(text);
  }
  return {
    activities: [...activities.values()],
    scales: [...scales.values()],
    unreadScales,
  };
}

/** Title and body as one note; Daylio's line breaks kept, its `<br>` too. */
export function daylioNote(title: string, body: string): string | null {
  const clean = (s: string) =>
    s
      .replace(/<br\s*\/?>/giu, "\n")
      .replace(/\r\n?/gu, "\n")
      .trim();
  const parts = [clean(title), clean(body)].filter(Boolean);
  return parts.length > 0 ? parts.join("\n\n") : null;
}

/**
 * Daylio's five default mood names in the languages its export is most often
 * written in, and HealthLog's own five words (added by the caller from every
 * shipped catalog). A renamed or added mood is not guessed: the preview asks.
 */
export const DAYLIO_DEFAULT_MOODS: Readonly<Record<string, number>> = {
  rad: 5,
  good: 4,
  meh: 3,
  bad: 2,
  awful: 1,
  super: 5,
  gut: 4,
  mittel: 3,
  okay: 3,
  ok: 3,
  schlecht: 2,
  mies: 1,
  furchtbar: 1,
  schrecklich: 1,
};

/** The identity of an entry: its date and minute, and a running number. */
export function daylioExternalId(
  dateKey: string,
  time: string,
  occurrence: number,
): string {
  const base = `daylio:${dateKey}T${time}`;
  return occurrence > 1 ? `${base}#${occurrence}` : base;
}
