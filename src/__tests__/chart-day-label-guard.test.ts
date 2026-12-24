/**
 * A point that stands on a calendar day is labelled as that day.
 *
 * Charts place a day at its noon-UTC anchor. Read back in the profile zone,
 * noon UTC is the next day from UTC+12 on, and a day key parsed as UTC
 * midnight is the day before everywhere west of UTC. A component that
 * handles day anchors formats them as calendar dates: a bare day key,
 * `dateShortSmartCalendar`, or `makeBucketLabelFormatters`.
 */
import { describe, expect, it } from "vitest";

import { makeFormatters } from "@/lib/format-locale";

import { readSourceFolder } from "./helpers/source-files";

/** Marks a component that places or reads day anchors. */
const HANDLES_DAY_ANCHORS =
  /T12:00:00|\bdayAnchor\(|\bdayKeyToTimestamp\(|\bstatedOrInstantDayKey\(|Date\.UTC\([^)]*, 12\)/;
/** A point's position handed to a date label, with the formatter's name. */
const POINT_LABEL =
  /\b(\w+)\.(?:date|dateShort|dateShortSmart|dateWithWeekday|dateWithWeekdaySmart)\(\s*(?:new Date\(|`|[\w$.!?[\]\s-]+\.(?:t|timestamp)\s*[,)])/g;
/** Formatters pinned to UTC read an anchor as the day it encodes. */
const PINNED_FORMATTER =
  /\b(\w+)(?: = (?:useMemo\(\s*\(\) =>\s*)?makeBucketLabelFormatters\(|: ReturnType<typeof makeBucketLabelFormatters>)/g;

/** The labels in a source that read a point in the profile zone. */
function profileZoneLabels(source: string): string[] {
  const pinned = new Set(
    [...source.matchAll(PINNED_FORMATTER)].map((match) => match[1]),
  );
  return [...source.matchAll(POINT_LABEL)]
    .filter((match) => !pinned.has(match[1]))
    .map((match) => match[0]);
}

/** A report source that turns a day key into its noon-UTC instant. */
const NOON_ANCHOR = /T12:00:00|\bdateOnlyAtNoonUtc\(/;

/** Compares the anchor in its query and prints nothing. */
const ANCHOR_IN_QUERY = new Set(["collect-medications.ts"]);

/** A lab reading's day, or the day a dose changed, resolved to its day key. */
const STATED =
  /\b(?:labReadingDay|statedOrInstantDayKey)\(\s*[\w.]+\.(?:takenAt|effectiveFrom|since)\b/g;
/** The same field handed to the report's formatter as an instant. */
const STATED_AS_INSTANT =
  /\bfmtDate\(\s*[\w.]+\.(?:takenAt|effectiveFrom|currentDose\.since)\b/g;

/** Draw real instants; the anchors in them belong to their day table. */
const REAL_INSTANTS = new Set(["custom-metrics/custom-metric-chart.tsx"]);

describe("labels of day-anchored points", () => {
  const anchored = [
    ...readSourceFolder("src/components", { floor: 700 }),
    ...readSourceFolder("src/app", { floor: 500 }),
  ]
    .map(([file, source]) => ({ file, source }))
    .filter(({ source }) => HANDLES_DAY_ANCHORS.test(source));

  it("finds the sources it guards", () => {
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
      .filter(({ file }) => !REAL_INSTANTS.has(file))
      .flatMap(({ file, source }) =>
        profileZoneLabels(source).map((label) => `${file}: ${label}`),
      );
    expect(offenders).toEqual([]);
  });

  it("tells a pinned formatter from the profile's in the same file", () => {
    const source = `
      const fmt = useFormatters();
      const tzFmt = useMemo(() => makeBucketLabelFormatters(locale, order));
      tzFmt.date(new Date(p.t)); fmt.dateShortSmart(new Date(p.t));
      fmt.dateShortSmart(series[0].t);`;
    expect(profileZoneLabels(source)).toEqual([
      "fmt.dateShortSmart(new Date(",
      "fmt.dateShortSmart(series[0].t)",
    ]);
  });

  it("hands a report's formatter the bare day key", () => {
    const reports = [
      ...readSourceFolder("src/components/clinician", { floor: 5 }),
      ...readSourceFolder("src/lib/doctor-report", { floor: 10 }),
      ...readSourceFolder("src/lib/doctor-report-pdf", { floor: 10 }),
      ...readSourceFolder("src/lib/treatment-series", { floor: 2 }),
    ];
    const offenders = reports
      .filter(([file]) => !file.includes("__tests__"))
      .filter(([file]) => !ANCHOR_IN_QUERY.has(file))
      .filter(([, source]) => NOON_ANCHOR.test(source))
      .map(([file]) => file);
    expect(offenders).toEqual([]);
    expect(
      NOON_ANCHOR.test("fmtDate(dateOnlyAtNoonUtc(day).toISOString())"),
    ).toBe(true);
  });

  it("dates a lab reading and a dose change by the day they state", () => {
    const sources = [
      ...readSourceFolder("src/components/clinician", { floor: 5 }),
      ...readSourceFolder("src/lib/doctor-report-pdf", { floor: 10 }),
    ]
      .filter(([file]) => !file.includes("__tests__"))
      .map(([file, source]) => ({ file, source }));
    // Read through the resolver, and never straight into the formatter.
    const reads = sources.flatMap(({ source }) => source.match(STATED) ?? []);
    expect(reads.length).toBeGreaterThanOrEqual(4);
    const offenders = sources.flatMap(({ file, source }) =>
      (source.match(STATED_AS_INSTANT) ?? []).map((hit) => `${file}: ${hit}`),
    );
    expect(offenders).toEqual([]);
    expect("fmtDate(lab.takenAt)".match(STATED_AS_INSTANT)).toHaveLength(1);
    expect(
      "fmtDate(\n  med.currentDose.since,\n)".match(STATED_AS_INSTANT),
    ).toHaveLength(1);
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
