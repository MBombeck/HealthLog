/**
 * A point that stands on a calendar day is labelled as that day.
 *
 * Charts place a day at its noon-UTC anchor. Read back in the profile zone,
 * noon UTC is the next day from UTC+12 on, and a day key parsed as UTC
 * midnight is the day before everywhere west of UTC: axis and tooltip then
 * named another day than the table under the same chart. A component that
 * handles day anchors formats them as calendar dates: a bare day key,
 * `dateShortSmartCalendar`, or `makeBucketLabelFormatters`.
 */
import { describe, expect, it } from "vitest";

import { makeFormatters } from "@/lib/format-locale";

import { readSourceFolder } from "./helpers/source-files";

/** Marks a component that places or reads day anchors. */
const HANDLES_DAY_ANCHORS =
  /T12:00:00|\bdayAnchor\(|\bdayKeyToTimestamp\(|\bdateOnlyInstantKey\(|Date\.UTC\([^)]*, 12\)/;
/** An instant handed to a formatter that reads it in the profile zone. */
const PROFILE_ZONE_LABEL =
  /\.(?:date|dateShort|dateShortSmart|dateWithWeekday|dateWithWeekdaySmart)\(\s*(?:new Date\(|`)/;

/** Draw real instants; the anchors in them belong to their day table. */
const REAL_INSTANTS = new Set(["custom-metrics/custom-metric-chart.tsx"]);

describe("labels of day-anchored points", () => {
  const anchored = readSourceFolder("src/components", { floor: 700 })
    .map(([file, source]) => ({ file, source }))
    .filter(({ source }) => HANDLES_DAY_ANCHORS.test(source));

  it("finds the components it guards", () => {
    expect(anchored.length).toBeGreaterThan(20);
    expect(anchored.map(({ file }) => file)).toEqual(
      expect.arrayContaining([
        "charts/medication-compliance-chart.tsx",
        "cycle/bbt-chart.tsx",
        "medications/detail/efficacy/efficacy-chart.tsx",
        "medications/dose-strength-curve.tsx",
      ]),
    );
  });

  it("never reads one in the profile zone", () => {
    const offenders = anchored
      .filter(
        ({ file, source }) =>
          !REAL_INSTANTS.has(file) &&
          // UTC-pinned formatters read the anchor as the day it encodes.
          !source.includes("makeBucketLabelFormatters") &&
          PROFILE_ZONE_LABEL.test(source),
      )
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it.each(["Pacific/Auckland", "America/Los_Angeles", "Europe/Berlin"])(
    "a bare day key reads as itself in %s",
    (timeZone) => {
      const fmt = makeFormatters("en", timeZone, "AUTO", "AUTO");
      expect(fmt.date("2025-12-20")).toBe("12/20/2025");
      expect(fmt.dateWithWeekdaySmart("2025-12-20")).toBe("Sat, 12/20/2025");
    },
  );
});
