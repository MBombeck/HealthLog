import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { scanSourceMatches } from "@/__tests__/helpers/source-files";

import { safeEqual } from "../safe-equal";

describe("safeEqual", () => {
  it("compares strings, and answers false instead of throwing", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
    // One character each way, two bytes against one.
    expect(safeEqual("abé", "abe")).toBe(false);
  });

  it("is what every comparison of two strings goes through", () => {
    // The shape that throws: string lengths compared, then byte buffers.
    const inline = scanSourceMatches(
      join(process.cwd(), "src"),
      /timingSafeEqual\(\s*Buffer\.from\(\w+(?:\.\w+)*\),/g,
      {
        fileFloor: 2000,
        matchFloor: 1,
        stripComments: true,
        include: (rel) =>
          !rel.startsWith("generated/") && !/__tests__\//.test(rel),
      },
    );
    // The archive header compares four bytes it read with four it knows.
    expect(inline.map((hit) => hit.file)).toEqual([
      "lib/export/passphrase-archive.ts",
    ]);
  });
});
