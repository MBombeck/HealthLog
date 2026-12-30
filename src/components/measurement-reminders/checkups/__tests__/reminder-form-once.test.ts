import { describe, expect, it } from "vitest";

import { getServerTranslator } from "@/lib/i18n/server-translator";

import {
  CADENCE_ONCE,
  formFromRecommendation,
  intervalLabel,
  toEditBody,
} from "../reminder-form";

const TODAY = "2026-12-30";

describe("the form a recommended check-up opens", () => {
  it("fills in the name and the rhythm", () => {
    const form = formFromRecommendation("Skin cancer screening", 730);
    expect(toEditBody(form, TODAY)).toMatchObject({
      label: "Skin cancer screening",
      measurementType: null,
      intervalDays: 730,
      rrule: null,
      anchorDate: null,
    });
  });

  it("is due once, today unless a day is chosen", () => {
    const form = formFromRecommendation("Ultrasound", null);
    expect(form.cadenceChoice).toBe(CADENCE_ONCE);
    expect(toEditBody(form, TODAY)).toMatchObject({
      intervalDays: null,
      rrule: null,
      anchorDate: TODAY,
    });
    expect(
      toEditBody({ ...form, anchorDate: "2027-02-01" }, TODAY).anchorDate,
    ).toBe("2027-02-01");
  });
});

describe("intervalLabel", () => {
  it("words whole years as years", () => {
    const { t } = getServerTranslator("de");
    expect(intervalLabel(365, t)).toBe("Jedes Jahr");
    expect(intervalLabel(1095, t)).toBe("Alle 3 Jahre");
    expect(intervalLabel(180, t)).toBe("Alle 180 Tage");
  });
});
