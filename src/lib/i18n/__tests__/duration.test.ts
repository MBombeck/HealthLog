import { describe, expect, it } from "vitest";

import { formatSeizureDuration } from "@/lib/doctor-report-pdf/seizure-section";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { formatDurationMinutes, splitHoursMinutes } from "../duration";

describe("splitHoursMinutes", () => {
  it("rounds the total before splitting, so a minute never reads 60", () => {
    expect(splitHoursMinutes(479.6)).toEqual({ hours: 8, minutes: 0 });
    expect(splitHoursMinutes(59.5)).toEqual({ hours: 1, minutes: 0 });
    expect(splitHoursMinutes(464.4)).toEqual({ hours: 7, minutes: 44 });
    expect(splitHoursMinutes(12)).toEqual({ hours: 0, minutes: 12 });
  });

  it("is the split the duration label prints", () => {
    const { t } = getServerTranslator("en");
    expect(formatDurationMinutes(479.6, t)).toBe(
      t("common.durationHoursMinutes", { hours: 8, minutes: 0 }),
    );
  });
});

it.each([
  [119.5, "2:00"],
  [105, "1:45"],
  [3599.5, "1:00 h"],
  [7180, "2:00 h"],
  [5400, "1:30 h"],
])("a seizure of %s seconds reads %s", (seconds, text) => {
  expect(formatSeizureDuration(seconds)).toBe(text);
});
