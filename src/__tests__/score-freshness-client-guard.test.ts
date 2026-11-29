/**
 * No client decides whether a day score is current or carried over.
 *
 * The server serves both answers for the sleep score and the readiness:
 * `current` (the number still shows), `carriedOver` (it is from an earlier
 * day), and `fresh` (about today, which only a sentence needs, and every
 * sentence is written on the server). A client that rebuilt one of them from
 * the others drifted: the score page went on gating on `fresh` while the
 * tiles had moved to `current`, so a carried readiness showed its number on
 * the tile and an empty ring on the page the tile opens; the tiles in turn
 * inferred "carried over" from `!stale && fresh === false`, which the app
 * would have had to rebuild a third time.
 *
 * So client code (components, pages, hooks) reads `current` and
 * `carriedOver`, never a score's `fresh`, and imports none of the server's
 * day rules. The one `fresh` it may read is the served display flag of a ring
 * (`DailyMorningRing.fresh`, `DashboardScoreRing.fresh`), named `ring.fresh`.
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
  /from\s+["']@\/lib\/(?:scores\/carry-over|sleep\/last-night|insights\/measurement-freshness)["']/;

/** A member read of `fresh`, except a ring's served flag. */
const FRESH_READ = /(?<![\w$])(?!ring\.)([\w$]+)\??\.fresh\b/g;

function clientFiles(): string[] {
  return walkSourceFiles(SRC, { floor: 2500 }).filter(
    (p) =>
      (p.startsWith("components/") ||
        p.startsWith("hooks/") ||
        (p.startsWith("app/") && !p.startsWith("app/api/"))) &&
      !p.includes("__tests__/"),
  );
}

describe("score freshness is served, never recomputed by a client", () => {
  const files = clientFiles().map((path) => ({
    path,
    source: stripComments(readSourceText(join(SRC, path)), path),
  }));

  it("walks the client tree", () => {
    expect(files.length).toBeGreaterThan(1500);
    // A matcher that matches nothing proves nothing: the served ring flag is
    // read at least once, and the pattern skips it.
    const ringReads = files.filter((f) => /\bring\.fresh\b/.test(f.source));
    expect(ringReads.length).toBeGreaterThan(0);
  });

  it("imports no server day rule", () => {
    const hits = files
      .filter((f) => SERVER_DAY_RULES.test(f.source))
      .map((f) => f.path);
    expect(hits).toEqual([]);
  });

  it("reads no score's fresh flag", () => {
    const hits: string[] = [];
    for (const { path, source } of files) {
      for (const m of source.matchAll(FRESH_READ)) {
        const line = source.slice(0, m.index).split("\n").length;
        hits.push(`${path}:${line} ${m[0]}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("would catch the reads it was written for", () => {
    const planted = [
      "const stale = (v.current ?? v.fresh) === false;",
      "if (v.fresh !== false) return;",
      "carriedNote: !stale && value?.fresh === false ? a : b,",
    ];
    for (const line of planted) {
      expect([...line.matchAll(FRESH_READ)].length, line).toBeGreaterThan(0);
    }
    expect([..."tile.ring.fresh && x".matchAll(FRESH_READ)]).toEqual([]);
    expect(
      SERVER_DAY_RULES.test('import { a } from "@/lib/scores/carry-over";'),
    ).toBe(true);
  });
});
