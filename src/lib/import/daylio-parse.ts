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
 * as a title and a body. Some exports carry a `scales` column with entries
 * like `pain 8/10, sleep 3/5`; a scale item in the activity list is read the
 * same way.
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

/** `13:12`, `9:05`, `1:12 PM`, `1:12 p.m.`, `13.12` → `HH:mm`; else null. */
export function daylioTime(raw: string): string | null {
  const m = /^(\d{1,2})[:.](\d{2})(?::\d{2})?\s*([ap])?\.?\s*m?\.?$/i.exec(
    raw.trim(),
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

/** A scale reading: `pain 8/10` → name `pain`, value 8 of 10. */
export interface DaylioScale {
  name: string;
  value: number;
  max: number;
}

const SCALE =
  /^(.{1,120}?)\s*[:=]?\s+(\d{1,4}(?:[.,]\d{1,2})?)\s*\/\s*(\d{1,4})$/u;

export function parseScale(item: string): DaylioScale | null {
  const m = SCALE.exec(item.trim());
  if (!m) return null;
  const name = m[1].trim();
  const value = Number(m[2].replace(",", "."));
  const max = Number(m[3]);
  if (!name || max < 1 || value < 0 || value > max) return null;
  return { name, value, max };
}

/** The unit a scale's custom metric carries: `/10`. */
export function scaleUnit(max: number): string {
  return `/${max}`;
}

/**
 * An activity cell and a scales cell → the entry's activities (deduplicated,
 * file spelling of the first occurrence kept) and its scale readings (a scale
 * named twice keeps the last value). A scale item in the activity list is a
 * scale, not an activity.
 */
export function splitDaylioItems(
  activitiesCell: string,
  scalesCell: string,
): { activities: string[]; scales: DaylioScale[] } {
  const activities = new Map<string, string>();
  const scales = new Map<string, DaylioScale>();
  const add = (item: string) => {
    const text = item.trim();
    if (!text) return;
    const scale = parseScale(text);
    if (scale) {
      scales.set(foldLabel(scale.name), scale);
      return;
    }
    const key = foldLabel(text);
    if (key && !activities.has(key)) activities.set(key, text);
  };
  activitiesCell.split("|").forEach(add);
  // A scales cell lists `pain 8/10, sleep 3/5`; a comma followed by a digit
  // is a decimal comma inside a value, not a separator.
  scalesCell.split(/\s*[|;]\s*|,(?!\d)/u).forEach(add);
  return { activities: [...activities.values()], scales: [...scales.values()] };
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
