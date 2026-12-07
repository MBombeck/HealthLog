/**
 * Structural guard: nothing under `src/` decides on its own which day a week
 * starts on (#1809).
 *
 * The first day of the week is a per-account setting, resolved in one place
 * (`src/lib/week-start.ts`: `resolveWeekStart`, `useWeekStart`,
 * `useWeekBucketStart`, `loadUserWeekStart`). Before the setting existed,
 * a Monday was written into the code a dozen ways: `(day + 6) % 7`,
 * `date_trunc('week', …)`, the ISO week-number algorithm (`getUTCDay() ||
 * 7`), a `weekStartsOn` literal, a grid built `ISO_WEEKDAYS.map(…)`. Each of
 * them would quietly keep a Monday week after a person chose Sunday. This
 * guard fails on any of those shapes outside the exemptions.
 *
 * Exempt, with the reason:
 *   - `src/lib/week-start.ts`: the resolver itself.
 *   - `src/lib/i18n/weekdays.ts`: `weekdayOrder`, which every grid calls
 *     with the resolved first day.
 *   - `src/lib/rollups/mood-rollups.ts`: the writer of the stored WEEK mood
 *     rows, which are ISO weeks on disk and read by no view; readers fold
 *     weeks from the DAY tier on the account's first day.
 *   - `src/lib/ai/coach/series-condense.ts`: names the month of a week key
 *     by its ISO Thursday; the key format does not change with the week
 *     start (`weekKeyOfDateKey`).
 *   - `src/lib/gamification/care-metrics.ts`: the weekly-consistency
 *     achievement counts Monday weeks; achievements are unlocked and stored,
 *     and moving their weeks would judge an earned achievement again.
 *
 * Out of scope by design, not by exemption: medication interval-week
 * schedules (`cadence.ts`, `recurrence.ts`) anchor dose weeks, which must not
 * move when a display setting changes.
 *
 * The matcher is held to finding the exempt files, and planted lines must
 * trip it, so an empty match set cannot pass as a clean tree.
 */
import { describe, expect, it } from "vitest";
import { isAbsolute, join, relative } from "node:path";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

const EXEMPT = new Set([
  "src/lib/week-start.ts",
  "src/lib/i18n/weekdays.ts",
  "src/lib/rollups/mood-rollups.ts",
  "src/lib/ai/coach/series-condense.ts",
  "src/lib/gamification/care-metrics.ts",
]);

const PATTERNS: ReadonlyArray<{ name: string; re: RegExp }> = [
  // JS day (0 = Sunday) to a Monday-first offset.
  { name: "monday-offset", re: /\+\s*6\s*\)\s*%\s*7/ },
  // Postgres' week is always ISO (Monday); use `sqlWeekStart`.
  { name: "sql-week-trunc", re: /date_trunc\(\s*'week'/ },
  // Weekday arithmetic on days since the epoch: 1970-01-01 was a Thursday,
  // so `(day - 4) % 7`, `(d + 3) % 7` or `(n + 3) / 7` pins a Monday week.
  { name: "epoch-weekday", re: /[-+]\s*[0-5]\s*\)\s*[%/]\s*7\b/ },
  // The ISO week-number algorithm: Sunday as day 7.
  { name: "iso-week-number", re: /get(?:UTC)?Day\(\)\s*\|\|\s*7/ },
  // date-fns week helpers default to a fixed day.
  {
    name: "date-fns-week",
    re: /\b(?:startOfWeek|endOfWeek|startOfISOWeek|endOfISOWeek|getISOWeek|setISOWeek)\b/,
  },
  // A hand-rolled ISO week helper (`isoWeekKey`, `isoWeekStartUtc`).
  { name: "iso-week-helper", re: /\bisoWeek(?!day)[A-Za-z]*\s*\(/ },
  // A literal first day handed to a date picker.
  { name: "week-starts-on-literal", re: /weekStartsOn\s*[=:]\s*\{?\s*[0-6]\b/ },
  // A week grid or picker drawn Monday first.
  { name: "monday-first-grid", re: /\bISO_WEEKDAYS\.(?:map|forEach)\(/ },
];

function matches(source: string): string[] {
  return PATTERNS.filter((p) => p.re.test(source)).map((p) => p.name);
}

function offenders(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const file of walkSourceFiles(SRC, { floor: 1000 })) {
    const abs = isAbsolute(file) ? file : join(SRC, file);
    const rel = relative(process.cwd(), abs);
    if (rel.includes("__tests__") || rel.startsWith("src/generated/")) continue;
    const found = matches(stripComments(readSourceText(abs), abs));
    if (found.length > 0) out.set(rel, found);
  }
  return out;
}

describe("no hard-coded first day of the week", () => {
  const hits = offenders();

  it("finds none outside the exemptions", () => {
    const outside = [...hits.entries()]
      .filter(([rel]) => !EXEMPT.has(rel))
      .map(([rel, names]) => `${rel}: ${names.join(", ")}`);
    expect(outside).toEqual([]);
  });

  it("still sees every exempt file, so the matcher is live", () => {
    expect([...hits.keys()].filter((rel) => EXEMPT.has(rel)).sort()).toEqual(
      [...EXEMPT].sort(),
    );
  });

  it("trips on planted lines", () => {
    expect(matches("const back = (d.getUTCDay() + 6) % 7;")).toEqual([
      "monday-offset",
    ]);
    expect(matches("SELECT date_trunc('week', m.day)")).toEqual([
      "sql-week-trunc",
    ]);
    expect(matches("const n = d.getUTCDay() || 7;")).toEqual([
      "iso-week-number",
    ]);
    expect(matches("startOfWeek(day, { weekStartsOn: 1 })")).toEqual([
      "date-fns-week",
      "week-starts-on-literal",
    ]);
    expect(matches("const key = isoWeekKey(at, tz);")).toEqual([
      "iso-week-helper",
    ]);
    expect(matches("<DayPicker weekStartsOn={1} />")).toEqual([
      "week-starts-on-literal",
    ]);
    expect(matches("ISO_WEEKDAYS.map((d) => name(d))")).toEqual([
      "monday-first-grid",
    ]);
    // The timeline's week cut before #1809's follow-up, verbatim.
    expect(
      matches("return dayKey(day - ((((day - 4) % 7) + 7) % 7));"),
    ).toEqual(["epoch-weekday"]);
    expect(matches("if ((d + 3) % 7 !== 0) continue;")).toEqual([
      "epoch-weekday",
    ]);
    expect(matches("Math.floor((dayNumber(start) - 4) / 7)")).toEqual([
      "epoch-weekday",
    ]);
    // Normalising a difference to the first day is not a hard-coded week.
    expect(matches("(isoWeekdayOf(d.getDay()) - firstDay + 7) % 7")).toEqual(
      [],
    );
    // The resolved forms pass.
    expect(matches("weekStartsOn={dayPickerWeekStart(firstDay)}")).toEqual([]);
    expect(matches("isoWeekdayOf(d.getUTCDay())")).toEqual([]);
  });
});
