/**
 * The export panel shows the period it sends.
 *
 * A saved length that is no preset (an export of a custom period stores one)
 * showed "Last 30 days" while 43 were sent, and a custom period with one date
 * sent the previous preset. Both the controls and the request read one
 * `ReportPeriod` now.
 */
import { describe, expect, it } from "vitest";

import { normaliseDateRange } from "@/lib/doctor-report-data";
import { REPORT_MAX_RANGE_DAYS } from "@/lib/doctor-report-range";

import {
  customPeriod,
  lastDaysPeriod,
  earliestStart,
  periodFromSavedDays,
  periodRequest,
  PRESET_RANGES,
} from "../report-period";

const TODAY = "2026-05-09";
const TZ = "Europe/Berlin";
const NOW = new Date("2026-05-09T12:00:00.000Z");

describe("a saved length", () => {
  it("stays a preset when it is one", () => {
    for (const days of PRESET_RANGES) {
      expect(periodFromSavedDays(days, TODAY)).toEqual({
        kind: "preset",
        days,
      });
    }
  });

  it("opens as the custom period of that length when it is none", () => {
    const period = periodFromSavedDays(43, TODAY);
    expect(period).toEqual({ kind: "custom", from: "2026-03-28", to: TODAY });
    // What it sends covers the 43 days, so saving it again keeps 43.
    const range = normaliseDateRange(periodRequest(period, TZ), NOW, TZ);
    expect(range.days).toBe(43);
    expect(range.end.toISOString()).toBe(NOW.toISOString());
  });
});

describe("a custom period", () => {
  it("opens on the preset that was selected, with both dates set", () => {
    expect(lastDaysPeriod(30, TODAY)).toEqual({
      kind: "custom",
      from: "2026-04-10",
      to: TODAY,
    });
    for (const days of PRESET_RANGES) {
      expect(periodRequest(lastDaysPeriod(days, TODAY), TZ)).not.toBeNull();
    }
  });

  it("ends today at the latest, whoever sets it", () => {
    expect(customPeriod("2026-04-01", "2026-05-23", TODAY)).toEqual({
      kind: "custom",
      from: "2026-04-01",
      to: TODAY,
    });
    expect(customPeriod("2026-05-20", "2026-05-23", TODAY)).toEqual({
      kind: "custom",
      from: TODAY,
      to: TODAY,
    });
  });

  it("sends nothing while a date is missing", () => {
    expect(periodRequest(customPeriod("", "", TODAY), TZ)).toBeNull();
    expect(periodRequest(customPeriod("2026-04-01", "", TODAY), TZ)).toBeNull();
    expect(periodRequest(customPeriod("", TODAY, TODAY), TZ)).toBeNull();
  });

  it("sends whole days of the record's own calendar", () => {
    expect(periodRequest(customPeriod("2026-05-01", TODAY, TODAY), TZ)).toEqual(
      {
        startDate: "2026-04-30T22:00:00.000Z",
        endDate: "2026-05-09T21:59:59.999Z",
      },
    );
  });

  it("starts no earlier than a report reaches back", () => {
    const end = "2026-05-01";
    const from = earliestStart(end);
    const request = periodRequest(customPeriod(from, end, TODAY), TZ);
    const range = normaliseDateRange(request, NOW, TZ);
    expect(range.days).toBe(REPORT_MAX_RANGE_DAYS);
    // The start sent is the start used: nothing was cut on the way.
    expect(range.start.toISOString()).toBe(
      (request as { startDate: string }).startDate,
    );
  });

  it("moves the start along when the end is set too far from it", () => {
    // 729 days up to the first end; the second end leaves the start 2 years
    // and 11 months back, which the server used to cut without a word.
    const first = customPeriod("2023-06-03", "2025-06-01", TODAY);
    expect(first).toMatchObject({ from: "2023-06-03" });
    const moved = customPeriod("2023-06-03", TODAY, TODAY);
    expect(moved).toEqual({
      kind: "custom",
      from: earliestStart(TODAY),
      to: TODAY,
    });
  });
});
