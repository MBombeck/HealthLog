import { describe, expect, it } from "vitest";

import { parseDecimalEntry } from "@/lib/measurements/entry-units";

import { resolveValueForUpdate, valueEditSeed } from "../value-update";

describe("valueEditSeed", () => {
  it("opens three decimals so that the same reader takes them back", () => {
    const seed = valueEditSeed({ value: 1.234 }, "de");
    expect(seed).toBe("1,234");
    expect(parseDecimalEntry(seed, "de")).toBe(1.234);
  });

  it("opens a text result empty", () => {
    expect(valueEditSeed({ value: null }, "de")).toBe("");
  });
});

describe("resolveValueForUpdate", () => {
  it("leaves an untouched value out of the update", () => {
    expect(
      resolveValueForUpdate({
        seed: "100.9",
        editorValue: "100.9",
        parsed: 100.9,
      }),
    ).toBeUndefined();
  });

  it("sends a changed value", () => {
    expect(
      resolveValueForUpdate({
        seed: "100.9",
        editorValue: "101,5",
        parsed: 101.5,
      }),
    ).toBe(101.5);
  });

  it("sends a value typed back to the same number in another spelling", () => {
    // "100,9" is a deliberate re-entry; the stored tail goes, as for any edit.
    expect(
      resolveValueForUpdate({
        seed: "100.9",
        editorValue: "100,9",
        parsed: 100.9,
      }),
    ).toBe(100.9);
  });
});
