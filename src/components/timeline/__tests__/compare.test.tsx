/**
 * The comparison on the client: which entries offer it, the stretch the
 * chart shows, and how the server's numbers read. All data invented.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type {
  TimelineCompareResponse,
  TimelineCompareValue,
  TimelineLane,
} from "@/lib/day/contract";
import { primeLocales } from "@/__tests__/helpers/prime-locales";
import { locales } from "@/lib/i18n/config";
import { I18nProvider } from "@/lib/i18n/context";

import {
  compareAlongside,
  compareWindow,
  isComparable,
  isTold,
  sharedTooFew,
  toldTexts,
  type ToldValue,
} from "../compare-model";
import { CompareTable, CompareTooFew } from "../compare-parts";
import { numberPair } from "@/lib/i18n/number-pair";
import { EntryChip } from "../entry-chip";
import type { SeriesValueFormat } from "../series-format";
import { SeriesLines } from "../series-lines";
import { SERIES_TEXT_X } from "../series-row-label";
import { fitText } from "../label-text";
import { labelColumnWidth, layoutTimeline } from "../timeline-geometry";
import { item, wordsIn } from "./timeline-fixture";

/** What a reader sees of static markup, tags left out. */
const wordsOf = (html: string) => html.split(/<[^>]+>/).join("");

// Drawn at once here; on the page they load with the first comparison.
vi.mock("../timeline-sheets.lazy", () => import("../compare-overlay"));

primeLocales("de");

const TODAY = "2026-12-20";
const DATE = "2026-11-10";

const format: SeriesValueFormat = {
  number: (_key, value) => String(Math.round(value)),
  unit: () => "mmHg",
  pair: (_key, from, to) => numberPair(from, to, 0, String, "mmHg"),
};

const value = (
  over: Partial<TimelineCompareValue> = {},
): TimelineCompareValue => ({
  key: "BLOOD_PRESSURE_SYS",
  unit: "mmHg",
  before: { mean: 134, days: 26 },
  after: { mean: 127, days: 24 },
  change: "down",
  ...over,
});

const compare = (
  over: Partial<TimelineCompareResponse> = {},
): TimelineCompareResponse => ({
  date: DATE,
  before: { from: "2026-10-13", to: "2026-11-09" },
  after: { from: DATE, to: "2026-12-07", complete: true },
  values: [value()],
  lanes: [],
  effectMedicationIds: [],
  ...over,
});

const medication: TimelineLane = {
  key: "medications",
  items: [
    item({ id: "m", kind: "medication", start: DATE, open: true, group: "m" }),
    item({ id: "d", kind: "doseChange", start: "2026-12-01", group: "m" }),
    item({ id: "p", kind: "pause", start: "2026-11-20", group: "m" }),
    item({
      id: "u",
      kind: "medication",
      start: "2026-11-01",
      open: true,
      group: "u",
      startKnown: false,
    }),
  ],
};

describe("isComparable", () => {
  const med = (over: Partial<TimelineLane["items"][number]>) =>
    isComparable(
      [medication],
      {
        lane: "medications",
        item: { ...medication.items[0], id: "m", ...over },
      },
      TODAY,
    );

  it("offers a stated start and a dose change", () => {
    expect(med({})).toBe(true);
    expect(med({ start: "2026-12-01" })).toBe(true);
  });

  it("offers no pause, no guessed start and no day nobody entered", () => {
    expect(med({ start: "2026-11-20" })).toBe(false);
    expect(med({ start: "2026-11-01", group: "u" })).toBe(false);
    expect(med({ start: "2026-11-11" })).toBe(false);
  });

  it("offers a life event only with its day, and nothing after today", () => {
    const life = (over: Partial<TimelineLane["items"][number]>) => {
      const event = item({ id: "e", kind: "lifeEvent", start: DATE, ...over });
      return isComparable(
        [{ key: "life", items: [event] }],
        { lane: "life", item: event },
        TODAY,
      );
    };
    expect(life({})).toBe(true);
    expect(life({ precision: "MONTH" })).toBe(false);
    expect(life({ start: "2026-12-21" })).toBe(false);
    // The fourteenth day after it is the first that can hold an answer.
    expect(life({ start: "2026-12-07" })).toBe(true);
    expect(life({ start: "2026-12-08" })).toBe(false);
    expect(life({ kind: "travel" })).toBe(false);
  });
});

describe("compareWindow", () => {
  it("shows both sides whole and never a day after today", () => {
    expect(compareWindow("2026-06-10", TODAY)).toEqual({
      from: "2026-04-26",
      to: "2026-07-25",
    });
    for (const date of [DATE, "2026-12-01", TODAY]) {
      const window = compareWindow(date, TODAY);
      expect(window.to).toBe(TODAY);
      expect(window.from).toBe("2026-09-21");
    }
  });
});

describe("compareAlongside", () => {
  it("names the others, a later dose of the same medication among them", () => {
    const answer = compare({
      lanes: [
        medication,
        {
          key: "illness",
          items: [
            item({ id: "c", kind: "episode", start: "2026-11-25", open: true }),
          ],
        },
      ],
    });
    const ids = (start: string) =>
      compareAlongside(
        answer,
        { lane: "medications", item: { ...medication.items[0], start } },
        TODAY,
      ).map((e) => `${e.item.id} ${e.item.start}`);
    expect(ids(DATE)).toContain("c 2026-11-25");
    // What merely runs through the weeks neither began nor ended in them.
    const throughout = compare({
      lanes: [
        {
          key: "illness",
          items: [
            item({
              id: "t",
              kind: "episode",
              start: "2026-01-05",
              end: "2026-12-19",
            }),
            item({
              id: "e",
              kind: "episode",
              start: "2026-01-05",
              end: "2026-11-20",
            }),
          ],
        },
      ],
      after: { from: DATE, to: "2026-12-07", complete: true },
    });
    expect(
      compareAlongside(
        throughout,
        { lane: "medications", item: medication.items[0] },
        TODAY,
      ).map((e) => e.item.id),
    ).toEqual(["e"]);
    // The entry itself is never its own company.
    const alone = compare({
      lanes: [{ key: "medications", items: [medication.items[0]] }],
    });
    expect(
      compareAlongside(
        alone,
        { lane: "medications", item: medication.items[0] },
        TODAY,
      ),
    ).toEqual([]);
  });
});

describe("toldTexts", () => {
  it("reads as the two shown numbers differ, signed, or as about the same", () => {
    const text = (over: Partial<TimelineCompareValue>) =>
      toldTexts(value(over) as ToldValue, format, "same").difference;
    expect(text({})).toBe("\u22127 mmHg");
    expect(text({ after: { mean: 140.4, days: 20 }, change: "up" })).toBe(
      "+6 mmHg",
    );
    expect(text({ change: "same" })).toBe("same");
    // A change too small to be seen in the shown numbers is none.
    expect(text({ after: { mean: 134.3, days: 20 }, change: "up" })).toBe(
      "same",
    );
  });
});

const tooFew = value({
  key: "WEIGHT",
  before: { mean: null, days: 18 },
  after: { mean: null, days: 6 },
  change: null,
});

const render = (node: React.ReactNode) =>
  renderToStaticMarkup(<I18nProvider initialLocale="de">{node}</I18nProvider>);

describe("sharedTooFew", () => {
  it("holds when no value has an average, with the days all of them share", () => {
    expect(sharedTooFew([tooFew, { ...tooFew, key: "PULSE" }])).toEqual({
      days: { before: 18, after: 6 },
    });
    expect(sharedTooFew([tooFew, value()])).toBeNull();
    expect(
      sharedTooFew([tooFew, { ...tooFew, after: { mean: null, days: 7 } }]),
    ).toEqual({ days: null });
    expect(sharedTooFew([])).toBeNull();
  });
});

describe("the numbers", () => {
  it("lists both averages with their days, or only the reason", () => {
    expect(isTold(tooFew)).toBe(false);
    const html = render(
      <CompareTable
        compare={compare({ values: [value(), tooFew] })}
        seriesLabel={(key) => key}
        seriesColor={() => "red"}
        seriesFormat={format}
      />,
    );
    expect(html).toContain("134 mmHg");
    expect(html).toContain("26 von 28 Tagen");
    expect(html).toContain("Zu wenige Messtage (18 davor, 6 danach)");
    expect(html).toContain("4 Wochen danach");
  });

  it("names no days where none are missing", () => {
    const full = { mean: 120, days: 28 };
    const html = render(
      <CompareTable
        compare={compare({
          values: [value({ before: full, after: full, change: "same" })],
        })}
        seriesLabel={(key) => key}
        seriesColor={() => "red"}
        seriesFormat={format}
      />,
    );
    expect(html).not.toContain("Tage");
  });

  it("reads out the numbers and nothing about why", () => {
    const html = render(
      <CompareTable
        compare={compare()}
        seriesLabel={() => "Blutdruck"}
        seriesColor={() => "red"}
        seriesFormat={format}
      />,
    );
    expect(
      html
        .split(/<[^>]+>/)
        .join("|")
        .split("|")
        .filter(Boolean),
    ).toEqual([
      "Durchschnitt",
      "4 Wochen davor",
      "4 Wochen danach",
      "Blutdruck",
      "\u22127 mmHg",
      "134 mmHg",
      "26 von 28 Tagen",
      "127 mmHg",
      "24 von 28 Tagen",
    ]);
  });

  it("gives a shared reason once and lists nothing", () => {
    const answer = compare({
      after: { from: DATE, to: "2026-11-15", complete: false },
      values: [tooFew, { ...tooFew, key: "PULSE" }],
    });
    const html = render(
      <>
        <CompareTooFew compare={answer} />
        <CompareTable
          compare={answer}
          seriesLabel={(key) => key}
          seriesColor={() => "red"}
          seriesFormat={format}
        />
      </>,
    );
    expect(html.match(/Zu wenige Messtage/g)).toHaveLength(1);
    expect(html).toContain("6 danach bis 15. Nov.");
    expect(html).not.toContain("<table");
  });

  it("gives the reason once too where the days differ a little", () => {
    const answer = compare({
      after: { from: DATE, to: "2026-11-28", complete: false },
      values: [tooFew, { ...tooFew, after: { mean: null, days: 7 } }],
    });
    const html = render(
      <>
        <CompareTooFew compare={answer} />
        <CompareTable
          compare={answer}
          seriesLabel={(key) => key}
          seriesColor={() => "red"}
          seriesFormat={format}
        />
      </>,
    );
    expect(wordsOf(html)).toBe("Zu wenige Messtage (danach bis 28. Nov.)");
  });

  it("says up to when the time after reaches while it runs", () => {
    const html = render(
      <CompareTable
        compare={compare({
          after: { from: DATE, to: "2026-11-28", complete: false },
        })}
        seriesLabel={(key) => key}
        seriesColor={() => "red"}
        seriesFormat={format}
      />,
    );
    expect(html).toContain("danach bis 28.");
    expect(html).not.toContain("4 Wochen danach");
  });

  it("draws both levels inside the row and fades the line, and leaves no trace without a comparison", () => {
    const window = compareWindow(DATE, TODAY);
    const layout = layoutTimeline({
      width: 1000,
      window,
      lanes: [],
      series: [
        {
          key: "BLOOD_PRESSURE_SYS",
          unit: "mmHg",
          points: [
            { t: "2026-10-12", mean: 130, count: 5 },
            { t: "2026-11-16", mean: 129, count: 5 },
          ],
          // What the chart hands in while comparing.
          ...{ holds: [134, 127] },
        },
      ],
      labSeries: [],
      bucket: "week",
      words: wordsIn(),
      startMissing: "",
      today: TODAY,
    });
    const row = layout.series[0];
    expect(row.lo).toBeLessThan(127);
    expect(row.hi).toBeGreaterThan(134);
    const lines = (answer: TimelineCompareResponse | null) =>
      render(
        <svg>
          <SeriesLines
            layout={layout}
            width={1000}
            selectedBucket={null}
            seriesLabel={(key) => key}
            seriesColor={() => "red"}
            fmt={format}
            compare={answer}
          />
        </svg>,
      );
    const comparing = lines(compare());
    expect(comparing).toContain('data-slot="timeline-compare-levels"');
    expect(comparing).toContain('opacity="0.28"');
    expect(comparing).toContain("\u22127 mmHg");
    const plain = lines(null);
    expect(plain).not.toContain("timeline-compare");
    expect(plain).not.toContain("0.28");
    expect(plain).toContain("129 mmHg");
    // The highest and lowest point give way to the two averages.
    expect(plain).toContain("timeline-series-extreme");
    expect(comparing).not.toContain("timeline-series-extreme");
  });
});

describe("the words", () => {
  it.each(locales)("fit the chart's narrowest name column in %s", (locale) => {
    const words = JSON.parse(
      readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8"),
    ) as { timeline: { compare: { same: string } } };
    const { same } = words.timeline.compare;
    const room = labelColumnWidth(0) - 12 - SERIES_TEXT_X;
    expect(fitText(same, room, 12)).toBe(same);
  });

  it("call a vaccination one, not the disease", () => {
    const html = render(
      <EntryChip
        lane="vaccinations"
        item={item({
          id: "v",
          kind: "vaccination",
          start: DATE,
          label: "Influenza",
        })}
      />,
    );
    expect(wordsOf(html)).toMatch(/^Impfung Influenza, /);
  });
});
