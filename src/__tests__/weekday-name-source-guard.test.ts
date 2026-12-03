/**
 * Structural guard: weekday names come from `src/lib/i18n/weekdays.ts`.
 *
 * Every hand-kept list of weekday names drifted somewhere: two-letter
 * "Mo Tu We" chips in English, a German "So Mo Di" list in an admin view,
 * and a date-order preference that let de-DE spell the weekday on an
 * English page. Names now come from `Intl.DateTimeFormat` in the UI
 * language through `weekdayName`, and this guard fails on a new literal
 * list of weekday names (English or German, short, two-letter or single
 * letter) anywhere under `src/`, and on a weekday-name key in the English
 * message bundle.
 *
 * Exempt, with the reason:
 *   - `src/lib/ai/coach/about-me.ts`: the prompt for the model is written
 *     per prompt language, not in the reader's UI language.
 *   - `src/lib/ai/coach/snapshot-series.ts`: stable keys in the model's
 *     snapshot, not text a person reads.
 *
 * The matcher is held to finding exactly those two, and a planted list
 * must trip it, so an empty match set cannot pass as a clean tree.
 */
import { describe, expect, it } from "vitest";
import { isAbsolute, join, relative } from "node:path";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";
import en from "../../messages/en.json";

const SRC = join(process.cwd(), "src");

const EXEMPT = new Set([
  "src/lib/ai/coach/about-me.ts",
  "src/lib/ai/coach/snapshot-series.ts",
]);

/** Three consecutive weekday names as string literals, any spacing. */
const NAME_SETS = [
  ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
  ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"],
  ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"],
  ["M", "T", "W", "T", "F", "S", "S"],
];

function listPattern(): RegExp {
  const runs: string[] = [];
  for (const set of NAME_SETS) {
    const week = [...set, ...set];
    for (let start = 0; start < 7; start++) {
      runs.push(
        week
          .slice(start, start + 3)
          .map((name) => `["'\`]${name}\\.?["'\`]`)
          .join("\\s*,\\s*"),
      );
    }
  }
  return new RegExp(`(?:${[...new Set(runs)].join("|")})`);
}

const LIST = listPattern();

function offenders(): string[] {
  const files = walkSourceFiles(SRC, { floor: 1000 });
  const hits: string[] = [];
  for (const file of files) {
    const abs = isAbsolute(file) ? file : join(SRC, file);
    const rel = relative(process.cwd(), abs);
    if (rel.includes("__tests__") || rel.startsWith("src/generated/")) continue;
    if (LIST.test(stripComments(readSourceText(abs), abs))) hits.push(rel);
  }
  return hits.sort();
}

describe("weekday names come from the shared helper", () => {
  const hits = offenders();

  it("finds no literal weekday-name list outside the exemptions", () => {
    expect(hits.filter((rel) => !EXEMPT.has(rel))).toEqual([]);
  });

  it("still sees the exempt lists, so the matcher is live", () => {
    expect(hits.length).toBeGreaterThanOrEqual(EXEMPT.size);
    expect(hits.filter((rel) => EXEMPT.has(rel))).toEqual([...EXEMPT].sort());
  });

  it("trips on a planted list", () => {
    expect(LIST.test(`const d = ["So", "Mo", "Di"];`)).toBe(true);
    expect(LIST.test(`const d = [\n  "Tue",\n  "Wed",\n  "Thu",\n];`)).toBe(
      true,
    );
    expect(LIST.test(`const d = ["M", "T", "W"];`)).toBe(true);
    expect(LIST.test(`const d = ["Mo.", "Di.", "Mi."];`)).toBe(true);
    expect(LIST.test(`const d = ["MO", "TU", "WE"];`)).toBe(false);
  });

  it("keeps short weekday names out of the English bundle", () => {
    const short = new Set(NAME_SETS.flat().filter((n) => n.length > 1));
    const found: string[] = [];
    const walk = (node: unknown, path: string) => {
      if (typeof node === "string") {
        if (short.has(node.replace(/\.$/, ""))) found.push(path);
        return;
      }
      if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node)) {
          walk(v, path ? `${path}.${k}` : k);
        }
      }
    };
    walk(en, "");
    expect(found).toEqual([]);
  });
});
