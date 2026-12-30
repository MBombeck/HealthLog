/**
 * A client's `computedAt` is read by one function
 * (`src/lib/measurements/computed-at.ts`), which holds a phone clock that runs
 * ahead to the server's. A route that parses the field itself stores a time
 * from the future, and the day then refuses every total after it.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { scanSourceMatches } from "./helpers/source-files";

const PARSED = /new Date\(\s*(?:\w+\.)*computedAt\s*,?\s*\)/g;

/** Backup files: the server's own word, not a phone's clock. */
const FROM_A_BACKUP = [
  "lib/export/health-score-backup.ts",
  "lib/export/nutrients-backup.ts",
  "lib/export/screen-time-backup.ts",
];

describe("computedAt from a client", () => {
  it("is parsed nowhere but in the shared function", () => {
    const hits = scanSourceMatches(join(process.cwd(), "src"), PARSED, {
      fileFloor: 2000,
      matchFloor: 1,
      stripComments: true,
      include: (rel) =>
        !rel.startsWith("generated/") && !/(^|\/)__tests__\//.test(rel),
    });
    expect([...new Set(hits.map((h) => h.file))].sort()).toEqual(FROM_A_BACKUP);
  });

  it("the matcher sees the parse", () => {
    expect("new Date(entry.computedAt)".match(PARSED)).toHaveLength(1);
    expect("new Date(parsed.data.computedAt)".match(PARSED)).toHaveLength(1);
  });
});
