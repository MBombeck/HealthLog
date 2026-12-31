/**
 * A reading the person deletes stays deleted, whichever sync would write it
 * again (#1815, #1814).
 *
 * Measurements are soft-deleted, and most provider syncs deliberately revive
 * a tombstoned row they fetch again: the server's own housekeeping retires
 * rows a provider later writes back (a re-scored night, a folded window), and
 * those must return. Before `deletedByPersonAt`, a reading the person deleted
 * looked exactly like those, so a Garmin, Withings, Google Health or
 * Nightscout re-read within its window brought it back.
 *
 * Two ends, both held here:
 *   - every delete the person makes stamps `personDeletion()`;
 *   - every write path that clears a measurement's `deletedAt` asks
 *     `deletedByPerson()` first, or is listed with the reason it may not.
 *
 * The write matcher looks for a `data:` or `update:` object that sets
 * `deletedAt: null`, or spreads the shared revival columns (`REVIVED_ROW`,
 * `revivalColumns(...)`), in a file that writes measurements, tolerant of
 * whitespace and line breaks, and asserts a floor, so a matcher that finds
 * nothing fails instead of passing. A file import reads the same rule through
 * `importRevives` / `revivalColumns`: a file the person imports lifts their
 * deletion, a sync never does (`personDeletionHolds`).
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const ROOT = process.cwd();

/** The deletes the person makes, by file. */
const PERSON_DELETES = [
  "src/app/api/measurements/[id]/route.ts",
  "src/app/api/measurements/bulk-delete/route.ts",
  "src/lib/measurements/delete-matching.ts",
];

const REVIVE =
  /\b(data|update)\s*:\s*\{[^{}]*?(\bdeletedAt\s*:\s*null|\.\.\.\s*(REVIVED_ROW\b|revivalColumns\s*\())/;

const EXEMPT: Readonly<Record<string, string>> = {
  "src/app/api/measurements/restore/route.ts":
    "the person's own Undo of their delete; it clears the stamp with the tombstone",
  "src/lib/measurements/create/create-readings.ts":
    "the person entering the reading again by hand",
  "src/lib/sleep/rating.ts":
    "the person rating the night again by hand; no sync writes this row",
  "src/lib/measurements/consolidate-daily-mean.ts":
    "folds live samples into the server's own day mean; a day the person deleted has no live samples left to fold",
  "src/lib/measurements/drain-per-sample-cumulative.ts":
    "folds live cumulative samples into the server's own day total; a deleted day has none left",
  "src/lib/jobs/removed-record-repair.ts":
    "puts back what a retired pass removed; its where asks for `deletedByPersonAt: null`",
  "src/lib/measurements/dense-intraday-retention.ts":
    "re-anchors the server's own folded hour over live samples; a deleted hour has none left",
};

function revivingFiles(): string[] {
  const out: string[] = [];
  for (const dir of ["src/lib", "src/app"]) {
    for (const rel of walkSourceFiles(join(ROOT, dir), { floor: 200 })) {
      if (/(^|\/)__tests__\//.test(rel) || /\.test\.tsx?$/.test(rel)) continue;
      const source = stripComments(readSourceText(join(ROOT, dir, rel)));
      if (/\.\s*measurement\s*\./.test(source) && REVIVE.test(source)) {
        out.push(`${dir}/${rel}`);
      }
    }
  }
  return out.sort();
}

describe("a reading the person deletes stays deleted", () => {
  const files = revivingFiles();

  it("finds the revive paths at all", () => {
    expect(files.length).toBeGreaterThanOrEqual(10);
  });

  it.each(files.filter((f) => !(f in EXEMPT)))(
    "%s asks deletedByPerson() before it revives a row",
    (file) => {
      const source = stripComments(readSourceText(join(ROOT, file)));
      // `deletionKeepsOut` is `deletedByPerson` under the write's origin;
      // `importRevives` and `revivalColumns` are the same rule on the
      // import paths. `deletedInHealthLog` is the wider rule of the phone's
      // samples: it refuses every deletion but the source's own.
      expect(source).toMatch(
        /\b(deletedByPerson|deletedInHealthLog|deletionKeepsOut|importRevives|revivalColumns)\s*\(/,
      );
    },
  );

  it("lists no exemption that revives nothing", () => {
    for (const file of Object.keys(EXEMPT)) {
      expect(files, file).toContain(file);
    }
  });

  it.each(PERSON_DELETES)("%s stamps the person's deletion", (file) => {
    const source = stripComments(readSourceText(join(ROOT, file)));
    expect(source).toMatch(/\bpersonDeletion\s*\(/);
  });
});
