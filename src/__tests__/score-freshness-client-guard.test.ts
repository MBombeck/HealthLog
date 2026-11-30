/**
 * No client decides whether a day score is about today.
 *
 * The server answers it for the sleep score and the readiness: `fresh` on
 * `SleepScoreValue`, `ReadinessValue`, the dashboard snapshot's `scoreRings`
 * and the morning card's rings, judged in the profile's zone. A client that
 * rebuilt the answer from the day the value names (`night`, `asOfDay`) would
 * judge it in the viewer's zone, and the app would have to build the same
 * rule a second time. The tiles once inferred "carried over" from two flags
 * that way; the rule here keeps that class from coming back.
 *
 * So client code (components, pages, hooks) imports none of the server's day
 * rules, and compares a score's `night` or `asOfDay` with nothing but null.
 */
import { describe, expect, it } from "vitest";
import { join } from "node:path";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(__dirname, "..");

/** Server-side day rules a client must not run. */
const SERVER_DAY_RULES =
  /from\s+["']@\/lib\/(?:sleep\/last-night|insights\/measurement-freshness)["']/;

/** A score's day compared with anything but null. */
const DAY_COMPARE =
  /\.(?:night|asOfDay)\s*(?:===|!==|<=?|>=?)\s*(?!null\b)[\w$"'`]|(?:===|!==|<=?|>=?)\s*[\w$.]+\.(?:night|asOfDay)\b/g;

function clientFiles(): string[] {
  return walkSourceFiles(SRC, { floor: 2500 }).filter(
    (p) =>
      (p.startsWith("components/") ||
        p.startsWith("hooks/") ||
        (p.startsWith("app/") && !p.startsWith("app/api/"))) &&
      !p.includes("__tests__/"),
  );
}

describe("score freshness is served, never derived by a client", () => {
  const files = clientFiles().map((path) => ({
    path,
    source: stripComments(readSourceText(join(SRC, path)), path),
  }));

  it("walks the client tree, and reads the served flag somewhere", () => {
    expect(files.length).toBeGreaterThan(1200);
    // A sweep that finds no reader of the served flag proves nothing.
    expect(files.some((f) => /\.fresh\b/.test(f.source))).toBe(true);
  });

  it("imports no server day rule", () => {
    const hits = files
      .filter((f) => SERVER_DAY_RULES.test(f.source))
      .map((f) => f.path);
    expect(hits).toEqual([]);
  });

  it("compares no score day with a day", () => {
    const hits: string[] = [];
    for (const { path, source } of files) {
      for (const m of source.matchAll(DAY_COMPARE)) {
        const line = source.slice(0, m.index).split("\n").length;
        hits.push(`${path}:${line} ${m[0]}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("would catch the reads it was written for", () => {
    const planted = [
      "const carried = v.fresh === false && v.night !== todayKey;",
      "if (ring.asOfDay === today) return;",
      "const stale = today > value.asOfDay;",
    ];
    for (const line of planted) {
      expect([...line.matchAll(DAY_COMPARE)].length, line).toBeGreaterThan(0);
    }
    expect([
      ..."!fresh && tile.ring.asOfDay !== null".matchAll(DAY_COMPARE),
    ]).toEqual([]);
    expect(
      SERVER_DAY_RULES.test('import { a } from "@/lib/sleep/last-night";'),
    ).toBe(true);
  });
});
