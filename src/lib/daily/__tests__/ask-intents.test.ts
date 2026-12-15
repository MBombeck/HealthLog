import { describe, expect, it } from "vitest";

import { doseMedicationId } from "@/lib/daily/ask-intents";

describe("doseMedicationId", () => {
  it("reads the medication id from a dose ask's item key", () => {
    expect(doseMedicationId("dose_window:med_1:2026-05-12T07:30:00.000Z")).toBe(
      "med_1",
    );
  });

  it("returns null for other asks, a placeholder id and no key", () => {
    expect(doseMedicationId("checkin:2026-05-12")).toBeNull();
    expect(doseMedicationId("dose_window:-:2026-05-12")).toBeNull();
    expect(doseMedicationId("dose_window:")).toBeNull();
    expect(doseMedicationId(undefined)).toBeNull();
  });
});
