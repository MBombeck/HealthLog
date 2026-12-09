import { describe, expect, it } from "vitest";

import { readSourceFolder } from "./helpers/source-files";

/**
 * Every read of sleep stage rows that selects the writer (`deviceType`) for
 * the night reader also selects `externalId`, which names the session a
 * source recorded (`sleep/session-mark.ts`). A reader without it cuts a
 * WHOOP nap into the night by proximity while every other surface keeps it
 * apart, and nothing else would notice.
 */
describe("sleep session mark reaches every night reader", () => {
  const files = readSourceFolder("src", {
    floor: 3000,
    include: (rel) => !rel.includes("__tests__") && !rel.includes("generated"),
  });

  it("selects externalId beside sleepStage and deviceType", () => {
    let seen = 0;
    const missing: string[] = [];
    for (const [file, text] of files) {
      const lines = text.split("\n");
      lines.forEach((line, i) => {
        if (!/^\s*sleepStage:\s*true,?\s*$/.test(line)) return;
        const window = lines.slice(Math.max(0, i - 12), i + 12).join("\n");
        if (!/deviceType:\s*true/.test(window)) return;
        seen += 1;
        if (!/externalId:\s*true/.test(window))
          missing.push(`${file}:${i + 1}`);
      });
    }
    expect(seen).toBeGreaterThan(10);
    expect(missing).toEqual([]);
  });

  /**
   * The access token is part of an `EXTERNAL` row's writer: without it two
   * bridges fold into one writer and the night counts each stage's spans
   * from both. The listed files read stage rows for something other than
   * the night (exports, the backup, the list and the import comparison).
   */
  const NOT_NIGHT_READERS = new Set([
    "app/api/export/measurements/route.ts",
    "app/api/export/route.ts",
    "lib/measurements/import-unchanged-rows.ts",
    "lib/measurements/list/measurement-list.ts",
  ]);

  it("selects ingestTokenId beside sleepStage and deviceType", () => {
    let seen = 0;
    const missing: string[] = [];
    for (const [file, text] of files) {
      if (NOT_NIGHT_READERS.has(file)) continue;
      const lines = text.split("\n");
      lines.forEach((line, i) => {
        if (!/^\s*sleepStage:\s*true,?\s*$/.test(line)) return;
        const window = lines.slice(Math.max(0, i - 12), i + 12).join("\n");
        if (!/deviceType:\s*true/.test(window)) return;
        seen += 1;
        if (!/ingestTokenId:\s*true/.test(window))
          missing.push(`${file}:${i + 1}`);
      });
    }
    expect(seen).toBeGreaterThan(10);
    expect(missing).toEqual([]);
  });
});
