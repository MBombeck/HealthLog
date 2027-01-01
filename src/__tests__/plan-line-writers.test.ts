/**
 * Structural guard: every write of an intake row either stores which planned
 * dose the row was decided for (`scheduling/plan-line.ts`) or is listed here
 * with the reason it does not.
 *
 * The fact travels beside the decided `Date` and a writer that forgets it fails
 * quietly: the row is stored, its plan line stays empty, and nobody can work it
 * out once the plan was edited. So the writes are counted per file. A new one,
 * also in a file that has others, fails until it is counted on one side or the
 * other. `tests/integration/dose-plan-line.test.ts` proves that the columns are
 * filled on each way a dose is recorded; this file only proves that no way was
 * added beside them.
 *
 * The matcher is textual and whitespace-tolerant. A write through raw SQL or a
 * renamed delegate is invisible to it.
 */
import { describe, expect, it } from "vitest";
import { join } from "node:path";

import { readSource, scanSourceMatches } from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

/** A write on the table, or the locked by-id update that wraps one. */
const WRITE =
  /\bmedicationIntakeEvent\s*\.\s*(?:create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\s*\(|\bupdateLiveRow\s*\(/g;

const STORES =
  /\b(?:planFactOf|planFactOfDose|planFactOfMove|restoredPlanFact)\s*\(/;

/** Files whose writes store the fact, with the number of writes in each. */
const STORED: Record<string, number> = {
  // The third is the Apple Health id added to a row that is decided already.
  "lib/medications/scheduling/slot-upsert.ts": 3,
  "lib/medications/scheduling/project-today-intakes.ts": 1,
  "lib/medications/ad-hoc-intake.ts": 1,
  // The second clears an injection site.
  "lib/medications/update-intake-event.ts": 2,
  "lib/medications/update-intake-status/take.ts": 1,
  "lib/medications/update-medication/plan-handover.ts": 1,
  "lib/medications/update-medication/moved-doses.ts": 1,
  "lib/jobs/intake-auto-take.ts": 2,
  "lib/jobs/reminder/medication-reminder-check.ts": 1,
  // The second is the wipe before the rows are written.
  "lib/export/medications-restore.ts": 2,
};

const REMOVES = "deletes or brings back rows; what a row was for stays on it";

/** Files whose writes do not, with their number and the reason. */
const LEFT_ALONE: Record<string, [writes: number, reason: string]> = {
  "app/api/medications/[id]/intake/bulk-delete/route.ts": [1, REMOVES],
  "app/api/medications/[id]/intake/purge/route.ts": [1, REMOVES],
  "lib/medications/course-end-placeholders.ts": [1, REMOVES],
  "lib/medications/courses.ts": [1, REMOVES],
  "lib/medications/delete-intake-event.ts": [1, REMOVES],
  "lib/medications/delete-intakes-by-external-ids.ts": [1, REMOVES],
  "lib/medications/intake-slot-dedup.ts": [1, REMOVES],
  "lib/medications/update-medication/write.ts": [2, REMOVES],
  "lib/jobs/removed-record-repair.ts": [1, REMOVES],
  "lib/jobs/measurement-tombstone-cleanup.ts": [1, REMOVES],
  "lib/medications/intake-import-write.ts": [
    4,
    "a file of past doses names times and no plan: the line is not known",
  ],
  "lib/medications/inventory/consumption.ts": [
    4,
    "books the stock of a dose that is decided already",
  ],
  "lib/medications/scheduling/slot-move.ts": [
    3,
    "the locked writes themselves: the caller's change carries the fact",
  ],
  "lib/medications/update-intake-status/update-intake-status.ts": [
    1,
    "skips, snoozes or reopens the row on its own slot; the row keeps its fact",
  ],
  "lib/jobs/intake-auto-skip.ts": [
    1,
    "marks an open row as missed on its own slot; the row keeps its fact",
  ],
};

describe("every write of an intake row stores its plan line or says why not", () => {
  const matches = scanSourceMatches(SRC, WRITE, {
    fileFloor: 1000,
    matchFloor: 30,
    stripComments: true,
    include: (rel) =>
      !rel.includes("__tests__") && !rel.startsWith("generated/"),
  });

  it("counts every write on one side or the other", () => {
    const found: Record<string, number> = {};
    for (const { file } of matches) found[file] = (found[file] ?? 0) + 1;
    expect(
      found,
      "A write of medicationIntakeEvent was added or removed. Store the fact with planFactOfDose (or planFactOf) and raise the count in STORED, or list it in LEFT_ALONE with the reason.",
    ).toEqual({
      ...STORED,
      ...Object.fromEntries(
        Object.entries(LEFT_ALONE).map(([file, [writes]]) => [file, writes]),
      ),
    });
  });

  it("each storing file reads the fact", () => {
    const silent = Object.keys(STORED).filter(
      (file) => !STORES.test(readSource(`src/${file}`, ["plan-line"])),
    );
    expect(silent).toEqual([]);
  });

  it("no file is on both sides", () => {
    expect(Object.keys(STORED).filter((file) => file in LEFT_ALONE)).toEqual(
      [],
    );
  });
});
