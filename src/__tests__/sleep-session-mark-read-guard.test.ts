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
});
