/**
 * Every workout insert answers to the person's deletions.
 *
 * A workout the person deletes in HealthLog leaves a tombstone
 * (`src/lib/workouts/tombstones.ts`), and the promise is that no sync writes
 * it back, whichever app or service it came from. That holds only while every
 * path that inserts a workout runs its rows through `withoutDeletedWorkouts`
 * first. Ten paths did so when the tombstone shipped (Garmin, Google Health,
 * Health Connect, the Apple Health export, Oura, Polar, Strava, WHOOP and the
 * batch ingest); an eleventh added later without it would quietly bring
 * deleted workouts back.
 *
 * So every file under `src/lib` and `src/app` that inserts a workout row
 * either calls the helper itself or is listed here with the reason it needs
 * not. The matcher tolerates whitespace and line breaks, and asserts it found
 * the known paths, so an empty match set fails instead of passing.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const ROOT = process.cwd();

/** A workout insert: `<client>.workout.create|createMany|createManyAndReturn|upsert(`. */
const INSERT =
  /\.\s*workout\s*\.\s*(create|createMany|createManyAndReturn|upsert)\s*\(/;

const EXEMPT: Readonly<Record<string, string>> = {
  "src/lib/workouts/batch-ingest/write.ts":
    "writes the plan of `ingest.ts`, whose entries already went through the helper",
  "src/lib/export/workouts-backup.ts":
    "a restore writes the file's workouts and their tombstones together; a file never holds a workout its own tombstones name",
};

function insertingFiles(): string[] {
  const out: string[] = [];
  for (const dir of ["src/lib", "src/app"]) {
    for (const rel of walkSourceFiles(join(ROOT, dir), { floor: 200 })) {
      if (/(^|\/)__tests__\//.test(rel) || /\.test\.tsx?$/.test(rel)) continue;
      const path = `${dir}/${rel}`;
      if (INSERT.test(stripComments(readSourceText(join(ROOT, path))))) {
        out.push(path);
      }
    }
  }
  return out.sort();
}

describe("workout tombstones", () => {
  const files = insertingFiles();

  it("finds the workout write paths at all", () => {
    expect(files.length).toBeGreaterThanOrEqual(10);
  });

  it.each(files.filter((f) => !(f in EXEMPT)))(
    "%s drops workouts the person deleted before it inserts",
    (file) => {
      const source = stripComments(readSourceText(join(ROOT, file)));
      expect(source).toMatch(/\bwithoutDeletedWorkouts\s*\(/);
    },
  );

  it("lists no exemption that inserts nothing", () => {
    for (const file of Object.keys(EXEMPT)) {
      expect(files, file).toContain(file);
    }
  });
});
