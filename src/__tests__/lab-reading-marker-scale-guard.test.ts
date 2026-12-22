/**
 * A lab reading's number, unit and window are resolved in one place,
 * `resolveLabReading` (`src/lib/labs/serialise.ts`), which puts an older
 * reading stored in another unit on its marker's scale or keeps it in its own.
 * The resolver that names the marker's unit without the number is private, so
 * no reader can print a stored figure beside it, and a verdict is computed
 * only where the number is known to be in its window's unit.
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import * as serialise from "@/lib/labs/serialise";

import { scanSourceMatches } from "./helpers/source-files";

const SRC = join(__dirname, "..");

describe("lab readings resolve their number with their unit", () => {
  it("keeps the field resolver that names the marker's unit alone private", () => {
    expect(Object.keys(serialise)).toContain("resolveLabReading");
    expect(Object.keys(serialise)).not.toContain("resolveLabFields");
  });

  it("classifies a reading only where its number is in its window's unit", () => {
    const callers = new Set(
      scanSourceMatches(SRC, /\bclassifyAgainstEffectiveRange\(/g, {
        fileFloor: 1000,
        matchFloor: 2,
        stripComments: true,
        include: (rel) =>
          !rel.includes("__tests__") &&
          !rel.startsWith("generated/") &&
          !/\.test\.tsx?$/.test(rel),
      }).map((m) => m.file),
    );
    // `labs-changes.ts` compares two readings in the row's own unit with the
    // window stored beside them; every other verdict is `resolveLabReading`'s.
    expect([...callers].sort()).toEqual([
      "lib/insights/labs-changes.ts",
      "lib/labs/reference-range.ts",
      "lib/labs/serialise.ts",
    ]);
  });
});
