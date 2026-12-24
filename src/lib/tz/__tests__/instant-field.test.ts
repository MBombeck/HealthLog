import { describe, expect, it } from "vitest";

import { instantFieldValue, instantFromField } from "@/lib/tz/instant-field";

const STORED = "2026-10-01T08:00:37.123Z";

describe("a stored instant in a date-time field", () => {
  it("shows the local minute and reads back as the stored instant", () => {
    const text = instantFieldValue(STORED);
    expect(text).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(instantFromField(text, STORED)).toBe(STORED);
  });

  it("reads another text, and a new entry's, as the minute it says", () => {
    const text = instantFieldValue("2026-10-01T09:15:00.000Z");
    expect(instantFromField(text, STORED)).toBe("2026-10-01T09:15:00.000Z");
    expect(instantFromField(text)).toBe("2026-10-01T09:15:00.000Z");
  });

  it("reads an emptied or unreadable field as none", () => {
    expect(instantFromField("", STORED)).toBeNull();
    expect(instantFromField("soon", STORED)).toBeNull();
    expect(instantFieldValue("soon")).toBe("");
  });
});
