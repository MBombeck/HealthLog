import { describe, expect, it } from "vitest";

import { resolveValueForUpdate } from "../value-update";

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
