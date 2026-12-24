import { describe, expect, it } from "vitest";

import type { MeasurementType } from "@/generated/prisma/client";

import { summarizeSleepNights } from "@/lib/analytics/sleep-night";

import { summaryLookups } from "../lookups";
import { measurementCards } from "../measurement-cards";

const AT = new Date("2026-12-10T06:00:00Z");
const NO_SLEEP = {
  summary: summarizeSleepNights([], "Europe/Berlin"),
  rows: [],
  tz: "Europe/Berlin",
  priorityJson: null,
};

function lookups(opts: { resting: boolean }) {
  const types: MeasurementType[] = opts.resting
    ? ["PULSE", "RESTING_HEART_RATE"]
    : ["PULSE"];
  return summaryLookups({
    // The newest pulse reading is a workout heart rate.
    latestEver: types.map((type) => ({
      type,
      value: type === "PULSE" ? 142 : 57,
      measured_at: AT,
    })),
    sparkBuckets: types.flatMap((type) =>
      [0, 1].map((i) => ({
        type,
        bucket_start: new Date(AT.getTime() - i * 86_400_000),
        mean: type === "PULSE" ? 88 : 58 + i,
        count: 10,
        sum_value: null,
      })),
    ),
    allTimeAggregate: types.map((type) => ({ type, count: 20 })),
  });
}

describe("the summary's pulse card is the web tile's statistic", () => {
  it("carries the resting heart rate once the account has resting rows", () => {
    const card = measurementCards(lookups({ resting: true }), NO_SLEEP).find(
      (c) => c.kind === "pulse",
    );
    expect(card?.pulseMeasure).toBe("RESTING_HEART_RATE");
    expect(card?.latestValue).toBe(57);
    expect(card?.sparkline).toEqual([58, 59]);
  });

  it("carries the pulse without resting rows", () => {
    const card = measurementCards(lookups({ resting: false }), NO_SLEEP).find(
      (c) => c.kind === "pulse",
    );
    expect(card?.pulseMeasure).toBe("PULSE");
    expect(card?.latestValue).toBe(142);
  });
});
