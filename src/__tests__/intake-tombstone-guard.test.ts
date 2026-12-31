/**
 * Structural guard: only a person's own action deletes a recorded dose.
 *
 * A dose that was taken or deliberately skipped is a record. Work that runs
 * on its own (a cron tick, a boot pass) may soft-delete an open row and
 * nothing else; a nightly pass that chose between two takes by the current
 * plan once removed real doses from the history.
 *
 * The rule, for every `medicationIntakeEvent.update*(` that sets `deletedAt`:
 * its own arguments carry `takenAt: null` and `skipped: false`, or the file is
 * on the list below, which says whose action the delete is. Nothing under
 * `src/lib/jobs` may be on it, nor a module a job imports directly. A
 * `delete*(` that removes the row itself has its own two-entry list.
 *
 * Limits, stated plainly. The matcher is textual: it reads the arguments of
 * the call, so a condition kept in a variable does not count, an `upsert` is
 * not read, and raw SQL is only checked for writing `deleted_at` at all. A
 * job reaching a listed module through a third one is not seen, and neither
 * is one that moves `scheduledFor` of a taken row; the integration test of
 * the nightly pass compares whole rows for that.
 */
import { describe, expect, it } from "vitest";
import { join } from "node:path";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

const PERSON_DELETES: Record<string, string> = {
  "app/api/medications/[id]/intake/purge/route.ts": "deletes the whole history",
  "app/api/medications/[id]/intake/bulk-delete/route.ts":
    "deletes the doses picked in the list",
  "lib/medications/delete-intake-event.ts": "deletes one dose",
  "lib/medications/delete-intakes-by-external-ids.ts":
    "doses the person deleted in Apple Health",
  "lib/medications/merge/carry-doses.ts":
    "the person says two medications are one; each dose is on the other in the same transaction",
  "lib/medications/merge/separate.ts":
    "the person takes that back; each dose returns in the same transaction",
  "lib/medications/scheduling/slot-move.ts":
    "assigns a dose to another slot; the target row takes it over in the same transaction",
  "lib/medications/update-medication/write.ts":
    "a schedule edit; open slots only, the condition is in `tombstoneWhere`",
};

/** Where an intake row leaves the table for good. */
const HARD_DELETES: Record<string, string> = {
  "lib/export/medications-restore.ts": "the person restores a backup",
  "lib/jobs/measurement-tombstone-cleanup.ts":
    "rows tombstoned longer than the retention window",
};

/** The arguments of every intake update in `source` that sets a tombstone. */
function tombstoneWrites(source: string): string[] {
  const code = stripComments(source);
  const out: string[] = [];
  for (const m of code.matchAll(
    /medicationIntakeEvent\s*\.\s*(?:update|updateMany|updateManyAndReturn)\s*\(/g,
  )) {
    const start = m.index + m[0].length;
    let depth = 1;
    let end = start;
    for (; end < code.length && depth > 0; end++) {
      if (code[end] === "(") depth++;
      else if (code[end] === ")") depth--;
    }
    const args = code.slice(start, end);
    const data = args.slice(args.search(/\bdata\s*[:,}]/));
    if (/\bdeletedAt\b(?!\s*:\s*null)|\w*[dD]eletion\(/.test(data)) {
      out.push(args);
    }
  }
  return out;
}

function opensOnly(args: string): boolean {
  const where = args.slice(0, args.search(/\bdata\s*[:,}]/));
  return (
    /\btakenAt\s*:\s*null\b/.test(where) &&
    /\bskipped\s*:\s*false\b/.test(where)
  );
}

function unconditional(source: string): number {
  return tombstoneWrites(source).filter((args) => !opensOnly(args)).length;
}

describe("only a person's own action deletes a recorded dose", () => {
  const files = walkSourceFiles(SRC, { floor: 3000 }).filter(
    (file) => !/__tests__|\.test\.|^generated\//.test(file),
  );
  const read = (file: string) => readSourceText(join(SRC, file));

  it("finds the writes it is about, the nightly pass among them", () => {
    const writers = files.filter((f) => tombstoneWrites(read(f)).length > 0);
    expect(writers).toContain("lib/medications/intake-slot-dedup.ts");
    expect(writers.length).toBeGreaterThan(Object.keys(PERSON_DELETES).length);
  });

  it("every other delete names an open row in its own condition", () => {
    const found = files.filter((f) => unconditional(read(f)) > 0).sort();
    expect(found).toEqual(Object.keys(PERSON_DELETES).sort());
  });

  it("lists no job, and no job imports a listed module", () => {
    const listed = Object.keys(PERSON_DELETES);
    expect(listed.filter((f) => f.startsWith("lib/jobs/"))).toEqual([]);
    const jobs = files.filter(
      (f) =>
        f.startsWith("lib/jobs/") ||
        f === "lib/medications/intake-slot-dedup.ts",
    );
    expect(jobs.length).toBeGreaterThan(150);
    const importing = jobs.filter((f) =>
      listed.some((l) => read(f).includes(`@/${l.replace(/\.ts$/, "")}"`)),
    );
    expect(importing).toEqual([]);
  });

  it("removes a row for good in the listed places only", () => {
    const found = files.filter((f) =>
      /medicationIntakeEvent\s*\.\s*delete(?:Many)?\s*\(/.test(
        stripComments(read(f)),
      ),
    );
    expect(found.sort()).toEqual(Object.keys(HARD_DELETES).sort());
  });

  it("no raw statement tombstones an intake row", () => {
    const raw = files.filter((f) =>
      /UPDATE\s+"?medication_intake_events"?[^;`]*\bSET\b[^;`]*"?deleted_at"?\s*=/i.test(
        stripComments(read(f)),
      ),
    );
    expect(raw).toEqual([]);
  });

  it("catches a delete that leaves the condition out", () => {
    const write = (where: string) =>
      `await tx.medicationIntakeEvent.updateMany({ where: { ${where} }, data: { deletedAt: new Date() } });`;
    expect(unconditional(write("id: { in: loserIds }, deletedAt: null"))).toBe(
      1,
    );
    expect(unconditional(write("id, takenAt: null"))).toBe(1);
    expect(unconditional(write("id, takenAt: null, skipped: false"))).toBe(0);
    expect(
      unconditional(
        "await tx.medicationIntakeEvent.updateMany({ where: { id }, data: { deletedAt: null } });",
      ),
    ).toBe(0);
  });
});
