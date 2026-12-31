import { describe, expect, it } from "vitest";

import type { TimelineItem } from "@/lib/day/contract";
import { shiftDateKey } from "@/lib/tz/format";

import { compareSpans, compareValue, itemsChanging } from "../compare";

const TODAY = "2026-12-20";
const DATE = "2026-10-20";

/** Day values from `from` on, one a day, `null` for a day without one. */
function days(from: string, values: ReadonlyArray<number | null>) {
  return new Map(
    values.flatMap((value, i) =>
      value === null
        ? []
        : [[shiftDateKey(from, i), { value, count: 1 }] as const],
    ),
  );
}
const fill = (n: number, value: number) => Array<number>(n).fill(value);

function compare(
  key: string,
  values: ReadonlyMap<string, { value: number; count: number }>,
  date = DATE,
  today = TODAY,
) {
  return compareValue(
    { key, unit: null, days: values },
    compareSpans(date, today),
    today,
  );
}

describe("compareSpans", () => {
  it("takes 28 days on each side, the entry's day opening the second", () => {
    expect(compareSpans(DATE, TODAY)).toEqual({
      before: { from: "2026-09-22", to: "2026-10-19" },
      after: { from: DATE, to: "2026-11-16", complete: true },
    });
  });

  it("ends today while the four weeks still run", () => {
    expect(compareSpans("2026-12-10", TODAY).after).toEqual({
      from: "2026-12-10",
      to: TODAY,
      complete: false,
    });
    expect(compareSpans(TODAY, TODAY).after).toEqual({
      from: TODAY,
      to: TODAY,
      complete: false,
    });
  });

  it("is complete on the 28th day and not a day earlier", () => {
    expect(compareSpans("2026-11-23", TODAY).after.complete).toBe(true);
    expect(compareSpans("2026-11-24", TODAY).after.complete).toBe(false);
  });
});

describe("compareValue", () => {
  it("averages each side over its own days and nothing outside", () => {
    const values = days("2026-09-21", [
      999, // the day before the four weeks
      ...fill(28, 80),
      ...fill(28, 78),
      999, // the day after them
    ]);
    // 999 kg is not plausible anyway, so ask with an own metric too.
    for (const key of ["WEIGHT", "metric:abc"]) {
      const out = compare(key, values);
      expect(out.before).toEqual({ mean: 80, days: 28 });
      expect(out.after).toEqual({ mean: 78, days: 28 });
    }
    expect(compare("WEIGHT", values).change).toBe("down");
  });

  it("tells no average under 14 measured days on either side", () => {
    const values = days("2026-09-22", [
      ...fill(28, 80),
      ...fill(13, 78),
      ...Array<null>(15).fill(null),
    ]);
    expect(compare("WEIGHT", values)).toMatchObject({
      before: { mean: null, days: 28 },
      after: { mean: null, days: 13 },
      change: null,
    });
    values.set("2026-11-16", { value: 78, count: 1 });
    expect(compare("WEIGHT", values)).toMatchObject({
      before: { mean: 80, days: 28 },
      after: { mean: 78, days: 14 },
      change: "down",
    });
  });

  it("keeps the averages of a small own metric apart", () => {
    const values = days("2026-09-22", [...fill(28, 0.008), ...fill(28, 0.012)]);
    expect(compare("metric:abc", values)).toMatchObject({
      before: { mean: 0.008 },
      after: { mean: 0.012 },
      change: "up",
    });
  });

  it("weighs measured days, not calendar days, across gaps", () => {
    const sparse = Array.from({ length: 56 }, (_, i) =>
      i % 2 === 0 ? (i < 28 ? 130 : 120) : null,
    );
    expect(compare("BLOOD_PRESSURE_SYS", days("2026-09-22", sparse))).toEqual({
      key: "BLOOD_PRESSURE_SYS",
      unit: null,
      before: { mean: 130, days: 14 },
      after: { mean: 120, days: 14 },
      change: "down",
    });
  });

  it("leaves a value no body has out of the average", () => {
    const values = days("2026-09-22", [...fill(28, 80), ...fill(28, 80)]);
    values.set("2026-10-25", { value: 8000, count: 1 });
    expect(compare("WEIGHT", values).after).toEqual({ mean: 80, days: 27 });
  });

  it("keeps one wild but possible day and names no change", () => {
    const values = days("2026-09-22", [...fill(28, 80), ...fill(28, 80)]);
    values.set("2026-10-25", { value: 120, count: 1 });
    const out = compare("WEIGHT", values);
    expect(out.after).toEqual({ mean: 81.43, days: 28 });
    expect(out.change).toBe("same");
  });

  it("does not count today's unfinished total", () => {
    const date = "2026-12-01";
    const values = days("2026-11-03", [...fill(28, 8000), ...fill(20, 8000)]);
    values.set(TODAY, { value: 200, count: 1 });
    expect(compare("ACTIVITY_STEPS", values, date).after).toEqual({
      mean: 8000,
      days: 19,
    });
    // A reading of today is a reading.
    const pulse = days("2026-11-03", [...fill(28, 60), ...fill(20, 60)]);
    expect(compare("RESTING_HEART_RATE", pulse, date).after.days).toBe(20);
  });
});

describe("itemsChanging", () => {
  const item = (rest: Partial<TimelineItem>): TimelineItem => ({
    id: "a",
    kind: "lifeEvent",
    start: DATE,
    end: null,
    open: false,
    precision: "DAY",
    startKnown: true,
    label: "",
    sub: null,
    href: null,
    group: null,
    ...rest,
  });
  const ids = (items: TimelineItem[]) =>
    itemsChanging(items, "2026-09-22", "2026-11-16").map((i) => i.id);

  it("takes what begins or ends inside, not what runs through", () => {
    expect(
      ids([
        item({ id: "starts", start: "2026-11-16", open: true }),
        item({ id: "ends", start: "2026-01-01", end: "2026-09-22" }),
        item({ id: "through", start: "2026-01-01", open: true }),
        item({ id: "over", start: "2026-01-01", end: "2026-09-21" }),
        item({ id: "later", start: "2026-11-17" }),
      ]),
    ).toEqual(["starts", "ends"]);
  });

  it("sends a medication whole and leaves menstrual cycles out", () => {
    expect(
      ids([
        item({ id: "m", kind: "medication", start: "2025-01-01", group: "m" }),
        item({ id: "d", kind: "doseChange", start: "2026-10-01", group: "m" }),
        item({
          id: "c",
          kind: "cycle",
          start: "2026-10-01",
          end: "2026-10-28",
        }),
        item({ id: "p", kind: "pregnancy", start: "2026-10-01", open: true }),
      ]),
    ).toEqual(["m", "d", "p"]);
  });
});
