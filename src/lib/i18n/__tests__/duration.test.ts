import { describe, expect, it } from "vitest";

import { formatSeizureDuration } from "@/lib/doctor-report-pdf/seizure-section";
import { formatDurationMinutes } from "@/lib/i18n/duration";

const t = (key: string, params?: Record<string, string | number>) =>
  key === "common.durationMinutes"
    ? `${params?.minutes}m`
    : `${params?.hours}h ${params?.minutes}m`;

describe("a duration is rounded before it is split", () => {
  it.each([
    [479.6, "8h 0m"],
    [479.4, "7h 59m"],
    [59.6, "1h 0m"],
    [42, "42m"],
    [492, "8h 12m"],
  ])("%s minutes read %s", (minutes, text) => {
    expect(formatDurationMinutes(minutes, t)).toBe(text);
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
});
