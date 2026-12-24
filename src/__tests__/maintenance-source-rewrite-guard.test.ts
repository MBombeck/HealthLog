/**
 * A background pass never changes who a reading belongs to.
 *
 * `source` says where a reading came from: the phone, a provider, a file the
 * person imported, a value they typed. Every source-aware rule hangs off it:
 * the per-type source priority, what a re-import may overwrite, what a
 * resync may resurrect, what the phone mirrors back into Apple Health.
 *
 * A boot pass from v1.5.6 folded "legacy" step rows into a daily total minted
 * as `MANUAL`, then soft-deleted the originals. It scanned `MANUAL` and
 * `IMPORT` rows too, on the assumption that only pre-v1.5.0 raw samples carry
 * those sources without a `stats:` key. The file importers proved that wrong:
 * an imported daily total was rewritten to `MANUAL` on the next restart, and a
 * higher re-import of the same day was deleted on the one after. The pass is
 * gone; this guard keeps the shape from coming back.
 *
 * Two rules, over every measurement write in the maintenance code (jobs, the
 * consolidation and drain family, the rollup tier):
 *
 *   1. An update payload never sets `source`. A pass that reshapes rows keeps
 *      their owner; changing it is a different reading, not a repair.
 *   2. No payload writes `MANUAL` or `IMPORT`. Those belong to the person and
 *      the file importers; a pass that mints one claims a reading nobody
 *      entered, and the next import or edit treats it as theirs.
 *
 * A tripwire over the literal text, not a proof: a payload built in a variable
 * is not read. The floors make sure the matcher still sees the writes it was
 * written against.
 */
import { describe, expect, it } from "vitest";
import { join } from "node:path";

import {
  readSourceText,
  requireFloor,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

/** The maintenance code: background jobs, the consolidation family, rollups. */
function isMaintenanceFile(rel: string): boolean {
  if (rel.includes("/__tests__/") || rel.endsWith(".test.ts")) return false;
  if (rel.startsWith("lib/jobs/") || rel.startsWith("lib/rollups/")) {
    return true;
  }
  return /^lib\/measurements\/(consolidat|drain-|dense-)[^/]*\.ts$/.test(rel);
}

const WRITE_RE =
  /\.\s*measurement\s*\.\s*(create|createMany|createManyAndReturn|upsert|update|updateMany)\s*\(/g;

/** The text between a bracket at `open` and its partner, exclusive. */
function balanced(text: string, open: number): string {
  const opener = text[open]!;
  const closer = opener === "(" ? ")" : "}";
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === opener) depth++;
    else if (text[i] === closer) {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return text.slice(open + 1);
}

interface Payload {
  file: string;
  line: number;
  kind: "create" | "update";
  body: string;
}

function payloadsOf(file: string, text: string): Payload[] {
  const out: Payload[] = [];
  for (const call of text.matchAll(WRITE_RE)) {
    const method = call[1]!;
    const args = balanced(text, call.index! + call[0].length - 1);
    const line = text.slice(0, call.index!).split("\n").length;
    for (const key of args.matchAll(/\b(data|create|update)\s*:\s*\{/g)) {
      const body = balanced(args, key.index! + key[0].length - 1);
      const kind =
        key[1] === "create" ||
        (key[1] === "data" && method.startsWith("create"))
          ? "create"
          : "update";
      out.push({ file, line, kind, body });
    }
  }
  return out;
}

const payloads = walkSourceFiles(SRC, { floor: 3000 })
  .filter(isMaintenanceFile)
  .flatMap((rel) =>
    payloadsOf(rel, stripComments(readSourceText(join(SRC, rel)), rel)),
  );

describe("maintenance passes keep a reading's source", () => {
  it("reads the maintenance writes it was written against", () => {
    requireFloor("maintenance measurement payloads", payloads, 15);
    requireFloor(
      "maintenance update payloads",
      payloads.filter((p) => p.kind === "update"),
      8,
    );
  });

  it("never sets source in an update payload", () => {
    const offenders = payloads
      .filter((p) => p.kind === "update" && /\bsource\b\s*[:,}]/.test(p.body))
      .map((p) => `${p.file}:${p.line}`);
    expect(offenders).toEqual([]);
  });

  it("never writes a MANUAL or IMPORT reading", () => {
    const offenders = payloads
      .filter((p) => /\bsource\s*:\s*"(MANUAL|IMPORT)"/.test(p.body))
      .map((p) => `${p.file}:${p.line}`);
    expect(offenders).toEqual([]);
  });
});
