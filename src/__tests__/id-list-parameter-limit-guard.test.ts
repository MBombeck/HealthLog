/**
 * Id lists that grow with the data stay under the bind-parameter limit.
 *
 * Postgres takes at most 32,767 bind parameters per statement and Prisma
 * binds every element of an `in` / `notIn` list. It splits one oversized `in`
 * list on its own, but only for the simplest filter shapes; beside a `notIn`
 * or a `not` on the same field the statement is refused. The dense fold sent
 * a day's sample ids that way, so a day of 33,000 or more heart-rate samples
 * failed on every run and kept its raw rows (#2224;
 * `tests/integration/dense-fold-parameter-limit.test.ts`).
 *
 * Two rules, one per half of that:
 *   - the consolidation family (the passes on `runConsolidation` and the fold
 *     helpers beside them) keys every write and read on a list of sample ids
 *     through `db-id-lists.ts`, so each statement carries one chunk;
 *   - nowhere in the tree does one filter put a list `in` beside a `notIn`
 *     or a `not` on the same field, the shape Prisma cannot split.
 *
 * The matchers are whitespace-tolerant and run on comment-free text; the
 * first rule's match count has a floor and the second rule's matcher is
 * shown to catch the #2224 shape, so neither can pass by matching nothing.
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  readSourceText,
  requireFloor,
  scanSourceMatches,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(__dirname, "..");
const LIB = join(SRC, "lib");

/** The consolidation passes and the fold helpers they share. */
const FOLD_FAMILY = /^measurements\/(consolidat|dense-|drain-|fold-)[^/]*\.ts$/;

/** A filter on `id` taking a list: `id: { in: <operand>`. */
const ID_LIST = /\bid\s*:\s*\{\s*in\s*:\s*[^,}\s]+/g;

/** One filter object holding a list `in` and then a `notIn` or `not`. */
const IN_BESIDE_EXCLUSION = /\{\s*in\s*:[^{}]*?,\s*(?:notIn|not)\s*:/g;

describe("id lists stay under the bind-parameter limit (#2224)", () => {
  it("the consolidation family filters sample ids one chunk at a time", () => {
    const lists = scanSourceMatches(LIB, ID_LIST, {
      fileFloor: 10,
      // The read, the delete and the tombstone of `fold-sample-writes.ts`,
      // which every pass of the family writes its samples through.
      matchFloor: 3,
      include: (rel) => FOLD_FAMILY.test(rel),
      stripComments: true,
    });
    const unchunked = lists.filter(
      (match) => !/in\s*:\s*chunk$/.test(match.text),
    );
    expect(
      unchunked.map((m) => `${m.file}:${m.line} ${m.text}`),
      "write samples through `fold-sample-writes.ts`, or chunk with `db-id-lists.ts`",
    ).toEqual([]);
  });

  it("no filter puts a list `in` beside a `notIn` or `not`", () => {
    const files = walkSourceFiles(SRC, { floor: 1_000 }).filter(
      (rel) => !rel.includes("__tests__/") && !rel.startsWith("generated/"),
    );
    requireFloor("source files", files, 1_000);
    const hits: string[] = [];
    for (const rel of files) {
      const text = stripComments(readSourceText(join(SRC, rel)), rel);
      for (const m of text.matchAll(IN_BESIDE_EXCLUSION)) {
        hits.push(`${rel}:${text.slice(0, m.index).split("\n").length}`);
      }
    }
    expect(
      hits,
      "filter the exclusion out of the list first, then chunk the list",
    ).toEqual([]);
  });

  it("the shape matcher catches the #2224 filter", () => {
    const shapes = [
      "where: { id: { in: [...input.ids], notIn: [...input.keep] } }",
      "where: {\n  id: {\n    in: sourceRowIds,\n    not: canonicalRowId,\n  },\n}",
    ];
    for (const shape of shapes) {
      expect([...shape.matchAll(IN_BESIDE_EXCLUSION)]).toHaveLength(1);
    }
    expect([
      ..."where: { id: { in: chunk }, deletedAt: { not: null } }".matchAll(
        IN_BESIDE_EXCLUSION,
      ),
    ]).toHaveLength(0);
  });
});
