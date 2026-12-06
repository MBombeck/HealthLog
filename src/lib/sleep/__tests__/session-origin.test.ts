import { describe, expect, it } from "vitest";

import { sessionOrigin } from "../session-origin";

describe("sessionOrigin", () => {
  it("names the origin most of the rows carry", () => {
    expect(
      sessionOrigin([
        { externalSourceVersion: "com.watch|maker A" },
        { externalSourceVersion: null },
        { externalSourceVersion: "com.phone|" },
        { externalSourceVersion: "com.watch|maker A" },
      ]),
    ).toBe("com.watch|maker A");
  });

  it("is null when no row names one", () => {
    expect(sessionOrigin([{ externalSourceVersion: null }, {}])).toBeNull();
    expect(sessionOrigin([])).toBeNull();
  });
});
