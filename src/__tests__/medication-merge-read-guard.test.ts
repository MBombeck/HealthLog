/**
 * Structural guard: a merged Apple Health medication (#2247) stays hidden.
 *
 * Its row is still in `medications`, inactive, without doses. A read that
 * forgets the filter would list the medication a person said is the same as
 * another one a second time, or open it for editing under its old id. So every
 * Prisma read of a medication carries `NOT_MERGED_AWAY`, reads active
 * medications only (a merged one is inactive for as long as it is merged), or
 * stands on the list below with the reason it may meet a hidden one.
 *
 * Textual, like its neighbours: it reads the `where` of the call. One built
 * elsewhere has to be on the list.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

const READ =
  /\bmedication\s*\.\s*(?:findMany|findFirst|findFirstOrThrow|findUnique|findUniqueOrThrow|count|groupBy|aggregate)\s*\(/g;

/** In the `where`: the filter itself, or active medications only. */
const HIDES =
  /\bNOT_MERGED_AWAY\b|\bactive:\s*true\b|\bmedicationActiveWhere\b|\bTARGET_WHERE\b|\bSTARTABLE_MEDICATION_WHERE\b|\bautoTakeEligibleWhere\b|\bWATCHED_MEDICATION_WHERE\b/;

/** `file` → how many of its reads may meet a hidden medication, and why. */
const MAY_MEET_HIDDEN: Record<string, { reads: number; reason: string }> = {
  "app/api/admin/status/route.ts": {
    reads: 1,
    reason: "counts the rows of the instance, whoever they belong to",
  },
  "app/api/sync/state/route.ts": {
    reads: 1,
    reason: "the newest medication write; a merge is one",
  },
  "lib/export/medications-backup.ts": {
    reads: 1,
    reason: "a disaster-recovery file carries the merge; a portable one hides",
  },
  "lib/export/relation-links-backup.ts": {
    reads: 1,
    reason: "the ids a disaster-recovery file carries; a portable one hides",
  },
  "lib/medication-category.ts": {
    reads: 1,
    reason: "reads whose medication it is, for a caller that has resolved it",
  },
  "lib/medications/create-medication.ts": {
    reads: 3,
    reason: "finds the hidden row to answer the phone with the one that stays",
  },
  "lib/medications/intake-slot-dedup.ts": {
    reads: 1,
    reason: "tidies stored rows per medication; nothing is shown",
  },
  "lib/medications/inventory/consumption.ts": {
    reads: 1,
    reason: "the stock of a dose, whose medication the caller has resolved",
  },
  "lib/medications/inventory/service.ts": {
    reads: 1,
    reason: "the medication of a pack the caller has resolved",
  },
  "lib/medications/lifecycle.ts": {
    reads: 1,
    reason: "after a dose write, whose medication the caller has resolved",
  },
  "lib/medications/merge/carry-doses.ts": {
    reads: 1,
    reason: "the strengths of the two medications being merged",
  },
  "lib/medications/scheduling/slot-upsert.ts": {
    reads: 1,
    reason: "a dose write, whose medication the caller has resolved",
  },
};

/** The text between the bracket at `open` and its partner. */
function bracketed(source: string, open: number): string {
  const [from, to] = source[open] === "{" ? ["{", "}"] : ["(", ")"];
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === from) depth += 1;
    else if (source[i] === to && --depth === 0) {
      return source.slice(open, i + 1);
    }
  }
  return source.slice(open);
}

/** The literal `where` of the call whose parenthesis is at `open`. */
function whereOf(source: string, open: number): string {
  const argument = bracketed(source, open);
  const where = /\bwhere:\s*\{/.exec(argument);
  return where
    ? bracketed(argument, where.index + where[0].length - 1)
    : (/\bwhere:[^{]*?,/.exec(argument)?.[0] ?? "");
}

function openReads(source: string): number {
  return [...source.matchAll(READ)].filter(
    (m) => !HIDES.test(whereOf(source, m.index + m[0].length - 1)),
  ).length;
}

describe("reads of a medication hide a merged one (#2247)", () => {
  const found = new Map<string, number>();
  let total = 0;
  for (const path of walkSourceFiles(SRC, { floor: 3000 })) {
    if (path.startsWith("generated/") || path.includes("__tests__")) continue;
    const source = stripComments(readSourceText(join(SRC, path)));
    total += [...source.matchAll(READ)].length;
    const open = openReads(source);
    if (open > 0) found.set(path, open);
  }

  it("finds the reads at all", () => {
    expect(total).toBeGreaterThan(80);
  });

  it("every read hides a merged medication or says why not", () => {
    const allowed = Object.fromEntries(
      Object.entries(MAY_MEET_HIDDEN).map(([file, { reads }]) => [file, reads]),
    );
    expect(Object.fromEntries([...found].sort())).toEqual(allowed);
  });

  it("the matcher tells the two apart", () => {
    expect(openReads("prisma.medication.findMany({ where: { userId } })")).toBe(
      1,
    );
    expect(
      openReads(
        "prisma.medication\n  .findFirst({ where: { id, ...NOT_MERGED_AWAY } })",
      ),
    ).toBe(0);
    // Selecting the flag is not filtering on it.
    expect(
      openReads(
        "prisma.medication.findMany({ where: { userId }, select: { active: true } })",
      ),
    ).toBe(1);
  });
});
