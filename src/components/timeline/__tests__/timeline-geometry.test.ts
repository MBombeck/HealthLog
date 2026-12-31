/**
 * v1.42 (#613) — the timeline's geometry: window, scale, grid, rows, labels
 * and value lines. The renderer paints exactly this, so the promises the
 * chart makes (no label on top of another, nothing past the card edge, an
 * unknown start says so) are pinned here.
 */
import { describe, expect, it } from "vitest";

import { estimateTextWidth, fitText, labelAnchor } from "../label-text";
import {
  LineOccupancy,
  NEIGHBOUR_GAP,
  PLOT_GUTTER,
  placeInsideEdge,
  placeText,
  seriesNameLines,
  createScale,
  layoutLane,
  layoutTimeline,
  windowFor,
  wrapToWidth,
  type LaneLayout,
  type TimelineLayout,
} from "../timeline-geometry";
import { gridTicks, todayLabelFits } from "../timeline-grid";
import {
  dateAtPointer,
  itemsInPeriod,
  latestDataDate,
  stepSelection,
} from "../timeline-interaction";
import { layoutSeries } from "../series-geometry";
import { itemLine } from "../item-words";
import { dayNumber } from "../timeline-dates";
import { TODAY, fullTimeline, item, wordsIn } from "./timeline-fixture";

const WORDS = wordsIn("de");

const FMT = {
  weekStart: 1 as const,
  year: (k: string) => k.slice(0, 4),
  monthShort: (k: string) => k.slice(5, 7),
  monthYear: (k: string) => `Monat ${k.slice(0, 7)}`,
};

function layoutAt(width: number): TimelineLayout {
  const tl = fullTimeline();
  return layoutTimeline({
    width,
    window: windowFor("all", TODAY, null, tl.range),
    lanes: tl.lanes,
    series: tl.series,
    bucket: tl.bucket,
    words: WORDS,
    startMissing: "Startdatum fehlt",
    today: TODAY,
  });
}

/** Every label's box, by the same estimate the layout uses. */
function boxes(lane: LaneLayout) {
  return lane.labels.map((l) => ({
    ...l,
    a: l.x,
    b: l.x + estimateTextWidth(l.text),
  }));
}

describe("text fitting", () => {
  it("cuts a name to its column with an ellipsis", () => {
    expect(fitText("Arzt und Eingriffe", 200, 13)).toBe("Arzt und Eingriffe");
    const cut = fitText("Arzt und Eingriffe", 60, 13);
    expect(cut.endsWith("…")).toBe(true);
    expect(estimateTextWidth(cut, 13)).toBeLessThanOrEqual(60);
  });

  it("wraps a note onto lines that fit, or drops it when a word cannot", () => {
    expect(wrapToWidth("Noch keine Daten", 200)).toEqual(["Noch keine Daten"]);
    expect(wrapToWidth("Noch keine Daten", 70)).toEqual([
      "Noch keine",
      "Daten",
    ]);
    expect(wrapToWidth("Noch keine Daten", 20)).toEqual([]);
  });
});

describe("windowFor", () => {
  it("follows the server range at `all`", () => {
    expect(
      windowFor("all", TODAY, null, { from: "2019-01-01", to: "2026-12-31" }),
    ).toEqual({ from: "2019-01-01", to: "2026-12-31" });
  });

  it("shows the last twelve months up to today", () => {
    expect(windowFor("year", TODAY, null)).toEqual({
      from: "2025-10-08",
      to: "2026-10-07",
    });
    // A selection inside them keeps the same window.
    expect(windowFor("year", TODAY, "2025-10-08")).toEqual({
      from: "2025-10-08",
      to: "2026-10-07",
    });
    // An older selection stays in view, with months on both sides.
    expect(windowFor("year", TODAY, "2025-01-03")).toEqual({
      from: "2024-07-01",
      to: "2025-06-30",
    });
  });

  it("shows the last three months up to today at `quarter`", () => {
    expect(windowFor("quarter", TODAY, null)).toEqual({
      from: "2026-07-08",
      to: "2026-10-07",
    });
    expect(windowFor("quarter", TODAY, "2026-07-08")).toEqual(
      windowFor("quarter", TODAY, null),
    );
    // Around an older selection: three whole months, ending in the past.
    expect(windowFor("quarter", TODAY, "2026-01-03")).toEqual({
      from: "2025-12-01",
      to: "2026-02-28",
    });
  });

  it("never ends after today, not even at the end of today's month", () => {
    for (const zoom of ["year", "quarter"] as const) {
      for (const today of ["2026-12-01", "2026-02-28", "2024-02-29"]) {
        expect(windowFor(zoom, today, null).to).toBe(today);
      }
    }
    expect(windowFor("all", "2026-12-01", null).to).toBe("2026-12-01");
  });

  it("keeps a chosen range as it is, a future end included", () => {
    expect(
      windowFor("range", TODAY, null, { from: "2026-09-01", to: "2026-11-30" }),
    ).toEqual({ from: "2026-09-01", to: "2026-11-30" });
  });

  it("ignores a selection in the future", () => {
    expect(windowFor("quarter", TODAY, "2027-05-01")).toEqual(
      windowFor("quarter", TODAY, null),
    );
  });
});

describe("createScale", () => {
  const scale = createScale({ from: "2026-01-01", to: "2026-12-31" }, 100, 465);

  it("maps the window onto the drawing width, one day per step", () => {
    expect(scale.x("2026-01-01")).toBe(100);
    expect(scale.x(dayNumber("2026-12-31") + 1)).toBe(465);
    expect(scale.x("2026-01-02") - scale.x("2026-01-01")).toBeCloseTo(1, 6);
  });

  it("reads a day back from x, clamped into the window", () => {
    expect(scale.dayAt(scale.xMid("2026-03-15"))).toBe("2026-03-15");
    expect(scale.dayAt(0)).toBe("2026-01-01");
    expect(scale.dayAt(10_000)).toBe("2026-12-31");
  });
});
describe("createScale with a gutter", () => {
  const quarter = { from: "2026-07-08", to: "2026-10-07" };

  it("puts the first and last day's middle one gutter in from each edge", () => {
    const scale = createScale(quarter, 164, 1440, PLOT_GUTTER);
    expect(scale.xMid(quarter.from)).toBeCloseTo(164 + PLOT_GUTTER, 6);
    expect(scale.xMid(quarter.to)).toBeCloseTo(1440 - PLOT_GUTTER, 6);
    expect(scale.x0).toBe(164);
    expect(scale.x1).toBe(1440);
    // At 1920 a day is wider than two gutters: half a day is the margin,
    // still the same at both ends.
    const wide = createScale(quarter, 164, 1920, PLOT_GUTTER);
    const half = (wide.x("2026-07-09") - wide.x("2026-07-08")) / 2;
    expect(half).toBeGreaterThan(PLOT_GUTTER);
    expect(wide.xMid(quarter.from) - 164).toBeCloseTo(half, 6);
    expect(1920 - wide.xMid(quarter.to)).toBeCloseTo(half, 6);
  });

  it("keeps the margin the same at both ends, in pixels, not in time", () => {
    const year = { from: "2025-10-08", to: "2026-10-07" };
    for (const width of [800, 1440, 1920]) {
      const scale = createScale(year, 164, width, PLOT_GUTTER);
      const left = scale.xMid(year.from) - scale.x0;
      const right = scale.x1 - scale.xMid(year.to);
      expect(left).toBeCloseTo(PLOT_GUTTER, 6);
      expect(right).toBeCloseTo(PLOT_GUTTER, 6);
    }
  });

  it("fills the plot with whole days once a day is wider than two gutters", () => {
    const week = { from: "2026-10-01", to: "2026-10-07" };
    const scale = createScale(week, 100, 800, PLOT_GUTTER);
    expect(scale.x(week.from)).toBeCloseTo(100, 6);
    expect(scale.x(dayNumber(week.to) + 1)).toBeCloseTo(800, 6);
  });

  it("reads every day back from its middle, and clamps outside", () => {
    const scale = createScale(quarter, 164, 1440, PLOT_GUTTER);
    for (const day of ["2026-07-08", "2026-08-15", "2026-10-07"]) {
      expect(scale.dayAt(scale.xMid(day))).toBe(day);
    }
    expect(scale.dayAt(164)).toBe("2026-07-08");
    expect(scale.dayAt(1440)).toBe("2026-10-07");
  });

  it("ends an open medication at the today line, its arrowhead inside the gutter", () => {
    const scale = createScale(quarter, 164, 1440, PLOT_GUTTER);
    const lane = layoutLane(
      {
        lane: {
          key: "medications",
          items: [
            item({
              id: "m",
              kind: "medication",
              start: "2026-05-01",
              open: true,
              label: "Ramipril",
            }),
          ],
        },
        top: 0,
      },
      quarter,
      scale,
      { words: WORDS, startMissing: "Startdatum fehlt", today: quarter.to },
    );
    const bar = lane.spans[0];
    expect(bar.xEnd).toBeCloseTo(scale.xMid(quarter.to), 6);
    // The arrowhead runs 1 to 7 px past the bar's end.
    expect(bar.xEnd + 7).toBeLessThanOrEqual(scale.x1);
  });
});

describe("value points at the edges", () => {
  it("holds a week that runs past today on the today line, clear of the edge", () => {
    const quarter = { from: "2026-07-08", to: "2026-10-07" };
    const scale = createScale(quarter, 164, 1440, PLOT_GUTTER);
    const [line] = layoutSeries(
      [
        {
          key: "WEIGHT",
          unit: "kg",
          points: [
            { t: "2026-07-06", mean: 80, count: 5 },
            { t: "2026-10-05", mean: 81, count: 5 },
          ],
        },
      ],
      0,
      quarter,
      scale,
      "week",
    );
    expect(line.points[0].x).toBeGreaterThanOrEqual(scale.markX0);
    expect(line.points.at(-1)!.x).toBeCloseTo(scale.xMid(quarter.to), 6);
    expect(scale.x1 - line.points.at(-1)!.x).toBeCloseTo(PLOT_GUTTER, 6);
  });
});

describe("labels at the right edge", () => {
  it("moves a name that would run past the edge inside, whole", () => {
    const occ = new LineOccupancy();
    const text = "Ein recht langer Name";
    const width = estimateTextWidth(text);
    const start = placeInsideEdge(occ, "0:above", 990, text, 164, 1000);
    expect(start).toBeCloseTo(1000 - width, 6);
    // Text that fits from where it starts stays there.
    expect(placeInsideEdge(occ, "1:above", 500, text, 164, 1000)).toBeNull();
    // A taken spot is not used.
    expect(placeInsideEdge(occ, "0:above", 990, text, 164, 1000)).toBeNull();
  });

  it("draws a name that may come out wider than estimated from the edge", () => {
    const text = "Common cold";
    const fits = 1000 - estimateTextWidth(text);
    // It just fits by the estimate, and its letters are wide.
    expect(labelAnchor({ x: fits - 2, text }, 1000)).toEqual({
      x: 1000,
      textAnchor: "end",
    });
    expect(labelAnchor({ x: fits - 40, text }, 1000)).toEqual({ x: fits - 40 });
  });

  it("never draws a name back over the mark it names", () => {
    // A name right of its mark is cut short instead of moved, one left of it
    // ends before it, however wide its letters come out.
    let beside = 0;
    for (let width = 760; width <= 1440; width += 7) {
      const { lanes, scale } = layoutAt(width);
      for (const lane of lanes) {
        for (const label of lane.labels) {
          const mark = lane.points.find((p) => p.item.id === label.itemId);
          if (!mark || Math.abs(label.y - 4 - mark.y) > 1) continue;
          beside += 1;
          const drawn = labelAnchor(label, scale.x1 - 2);
          if (label.x > mark.x) expect(drawn).toEqual({ x: label.x });
          else expect(drawn.x).toBeLessThan(mark.x);
        }
      }
    }
    expect(beside).toBeGreaterThan(0);
  });

  it("never draws a label past the plot at 1440 and 1920", () => {
    for (const width of [1440, 1920]) {
      const layout = layoutAt(width);
      expect(layout.lanes.flatMap(boxes).length).toBeGreaterThan(0);
      for (const lane of layout.lanes) {
        for (const box of boxes(lane)) {
          expect(box.b).toBeLessThanOrEqual(layout.scale.x1);
          expect(box.a).toBeGreaterThanOrEqual(layout.scale.x0);
        }
      }
    }
  });
});

describe("gridTicks", () => {
  it("labels years at `all` and drops labels that would touch", () => {
    const window = { from: "2019-01-01", to: "2026-12-31" };
    const wide = gridTicks(window, "all", createScale(window, 164, 1100), FMT);
    expect(wide.filter((t) => t.label).map((t) => t.label)).toEqual([
      "2019",
      "2020",
      "2021",
      "2022",
      "2023",
      "2024",
      "2025",
      "2026",
    ]);
    const narrow = gridTicks(window, "all", createScale(window, 140, 330), FMT);
    const labelled = narrow.filter((t) => t.label);
    expect(labelled.length).toBeLessThan(8);
    for (let i = 1; i < labelled.length; i++) {
      const prevEnd =
        labelled[i - 1].x + 6 + estimateTextWidth(labelled[i - 1].label!, 12);
      expect(labelled[i].x + 6).toBeGreaterThanOrEqual(prevEnd);
    }
  });

  it("lets the axis labels win over the Today label", () => {
    const window = { from: "2019-01-01", to: "2026-12-31" };
    const scale = createScale(window, 164, 1100);
    const ticks = gridTicks(window, "all", scale, FMT);
    // Early October: clear of the 2026 label, room for "Heute".
    expect(todayLabelFits(ticks, scale.xMid("2026-10-07"), 30, 164)).toBe(true);
    // Mid January: right on top of the 2026 label.
    expect(todayLabelFits(ticks, scale.xMid("2026-01-20"), 30, 164)).toBe(
      false,
    );
  });

  it("draws months at `year` and weekly lines at `quarter`", () => {
    const year = { from: "2025-11-01", to: "2026-10-31" };
    expect(
      gridTicks(year, "year", createScale(year, 164, 1200), FMT),
    ).toHaveLength(12);
    const quarter = { from: "2025-12-01", to: "2026-02-28" };
    const ticks = gridTicks(
      quarter,
      "quarter",
      createScale(quarter, 164, 1200),
      FMT,
    );
    expect(ticks.filter((t) => t.major)).toHaveLength(3);
    expect(ticks.filter((t) => !t.major).length).toBeGreaterThanOrEqual(11);
  });
});

describe("layoutLane", () => {
  const window = { from: "2019-01-01", to: "2026-12-31" };
  const scale = createScale(window, 164, 1200);
  const opts = { words: WORDS, startMissing: "Startdatum fehlt", today: TODAY };

  it("puts overlapping periods on separate rows and lets later ones reuse a free row", () => {
    const lane = fullTimeline().lanes.find((l) => l.key === "illness")!;
    const layout = layoutLane({ lane, top: 0 }, window, scale, opts);
    const chronic = layout.spans.find((s) => s.item.id === "ill-chronic")!;
    const episodes = layout.spans.filter((s) => s.item.kind === "episode");
    expect(chronic.row).toBe(0);
    expect(new Set(episodes.map((s) => s.row))).toEqual(new Set([1]));
    expect(layout.rows).toBe(2);
  });

  it("draws one row per medication: its dose changes cut the bar, its pause is a gap in it", () => {
    const lane = fullTimeline().lanes.find((l) => l.key === "medications")!;
    const layout = layoutLane({ lane, top: 0 }, window, scale, opts);
    // Ramipril, Ibuprofen and the winter Vitamin D: three medications,
    // three rows, though the lane holds seven items.
    expect(layout.rows).toBe(3);
    const rowOf = (id: string) =>
      new Set(
        [...layout.spans, ...layout.points]
          .filter((m) => m.item.id === id)
          .map((m) => m.row),
      );
    // Ramipril's bar is cut at its dose change into two pieces, each
    // carrying its own dose, on one row with its pause.
    const ramipril = layout.spans.filter(
      (s) => s.item.id === "med-1" && !s.pause,
    );
    expect(ramipril.map((s) => s.segment?.dose)).toEqual([null, "5\u00a0mg"]);
    expect(ramipril.map((s) => s.segment?.change?.id ?? null)).toEqual([
      null,
      "dose-1",
    ]);
    expect(ramipril[0].xEnd).toBeLessThan(ramipril[1].xStart);
    const pause = layout.spans.find((s) => s.item.id === "pause-1")!;
    expect(pause.pause).toBe(true);
    expect([...rowOf("med-1")]).toEqual([pause.row]);
    // The dose change is no mark of its own any more: it is the cut.
    expect(layout.points.some((p) => p.item.id === "dose-1")).toBe(false);
    // Three winter courses of one medication share one row.
    const vitamin = new Set([
      ...rowOf("course-1"),
      ...rowOf("course-2"),
      ...rowOf("course-3"),
    ]);
    expect(vitamin.size).toBe(1);
    expect(vitamin.has(pause.row)).toBe(false);
  });

  it("names the dose of a piece that runs into the window, set by a change before it", () => {
    const lane = fullTimeline().lanes.find((l) => l.key === "medications")!;
    const year = { from: "2024-01-01", to: "2024-12-31" };
    const layout = layoutLane(
      { lane, top: 0 },
      year,
      createScale(year, 164, 1200),
      opts,
    );
    // Ramipril's first piece ended in 2020 and is not drawn; the piece in
    // the window carries the dose of the 2020 change, outside the window.
    const ramipril = layout.spans.filter(
      (s) => s.item.id === "med-1" && !s.pause,
    );
    expect(ramipril.map((s) => s.segment?.dose)).toEqual(["5\u00a0mg"]);
    expect(ramipril[0].clippedLeft).toBe(true);
    expect(layout.labels.map((l) => l.text)).toContain("Ramipril 5\u00a0mg");
    // Ibuprofen (2022) has nothing in 2024: no row for it.
    expect(layout.spans.some((s) => s.item.id === "med-2")).toBe(false);
    expect(layout.rows).toBe(2);
    // The 2021 pause lies outside the window and is not drawn at its edge.
    expect(layout.spans.some((s) => s.item.id === "pause-1")).toBe(false);
  });

  it("does not draw a medication twice when it has a course", () => {
    // One medication sent as its own span, a course and two dose changes:
    // the Mounjaro case, once two bars on two rows.
    const items = [
      item({
        id: "mj",
        group: "mj",
        kind: "medication",
        start: "2025-01-06",
        open: true,
        label: "Mounjaro",
        sub: "7,5 mg",
      }),
      item({
        id: "mj-course",
        group: "mj",
        kind: "course",
        start: "2025-01-06",
        open: true,
        label: "Mounjaro",
      }),
      item({
        id: "mj-25",
        group: "mj",
        kind: "doseChange",
        start: "2025-01-06",
        label: "Mounjaro",
        sub: "2,5 mg",
      }),
      item({
        id: "mj-5",
        group: "mj",
        kind: "doseChange",
        start: "2025-03-03",
        label: "Mounjaro",
        sub: "5 mg",
      }),
      item({
        id: "mj-75",
        group: "mj",
        kind: "doseChange",
        start: "2025-06-02",
        label: "Mounjaro",
        sub: "7,5 mg",
      }),
      item({
        id: "mj-pause",
        group: "mj",
        kind: "pause",
        start: "2025-08-01",
        end: "2025-08-20",
        label: "Mounjaro",
      }),
    ];
    const wide = createScale(
      { from: "2025-01-01", to: "2025-12-31" },
      164,
      1400,
    );
    const layout = layoutLane(
      { lane: { key: "medications", items }, top: 0 },
      { from: "2025-01-01", to: "2025-12-31" },
      wide,
      { ...opts, today: "2025-12-31" },
    );
    expect(layout.rows).toBe(1);
    const pieces = layout.spans.filter((s) => !s.pause);
    expect(pieces.every((s) => s.item.id === "mj-course")).toBe(true);
    expect(pieces.map((s) => s.segment?.dose)).toEqual([
      "2,5\u00a0mg",
      "5\u00a0mg",
      "7,5\u00a0mg",
    ]);
    // Only the last piece runs on; only the first could carry a lead-in.
    expect(pieces.map((s) => s.segment?.last)).toEqual([false, false, true]);
    expect(pieces.map((s) => s.segment?.first)).toEqual([true, false, false]);
    // The name stands once, with the first dose; the later doses above
    // where they begin.
    expect(layout.labels.map((l) => l.text)).toEqual([
      "Mounjaro 2,5\u00a0mg",
      "5\u00a0mg",
      "7,5\u00a0mg",
      "Mounjaro pausiert",
    ]);
    const pause = layout.spans.find((s) => s.pause)!;
    expect(pause.row).toBe(0);
    expect(pause.xStart).toBeGreaterThan(pieces[2].xStart);
    expect(pause.xEnd).toBeLessThan(pieces[2].xEnd);
  });

  it("labels a pause as a pause, above the medication it interrupts", () => {
    const lane = fullTimeline().lanes.find((l) => l.key === "medications")!;
    const wide = createScale(
      { from: "2021-01-01", to: "2021-12-31" },
      164,
      1200,
    );
    const layout = layoutLane(
      { lane, top: 0 },
      { from: "2021-01-01", to: "2021-12-31" },
      wide,
      opts,
    );
    const label = layout.labels.find((l) => l.itemId === "pause-1");
    expect(label?.text).toBe("Ramipril pausiert");
  });

  it("starts an open period at its start and runs it to today", () => {
    const lane = fullTimeline().lanes.find((l) => l.key === "allergies")!;
    const layout = layoutLane({ lane, top: 0 }, window, scale, opts);
    const grass = layout.spans.find((s) => s.item.id === "al-1")!;
    expect(grass.clippedLeft).toBe(true);
    expect(grass.xStart).toBe(164);
    expect(grass.xEnd).toBeCloseTo(scale.xMid(TODAY), 6);
  });

  it("names an unknown start in the label", () => {
    const unknown = item({
      id: "m",
      kind: "medication",
      start: "2024-05-01",
      open: true,
      startKnown: false,
      label: "Ramipril",
      sub: "5 mg",
    });
    expect(itemLine(unknown, WORDS, "Startdatum fehlt")).toBe(
      "Ramipril 5\u00a0mg (Startdatum fehlt)",
    );
    const layout = layoutLane(
      { lane: { key: "medications", items: [unknown] }, top: 0 },
      window,
      scale,
      opts,
    );
    expect(layout.labels[0].text).toContain("Startdatum fehlt");
  });

  it("names life events beside their diamonds, clear of the glyph", () => {
    const lane = fullTimeline().lanes.find((l) => l.key === "life")!;
    const layout = layoutLane({ lane, top: 0 }, window, scale, opts);
    expect(layout.labels.map((l) => l.text)).toEqual([
      "Geburt Tochter",
      "Umzug",
      "Neue Stelle",
    ]);
    for (const label of layout.labels) {
      const point = layout.points.find((p) => p.item.id === label.itemId)!;
      // Right of the glyph, or left of it when the next mark is too near.
      const right = label.x > point.x + 7;
      const left = label.x + estimateTextWidth(label.text) < point.x - 7;
      expect(right || left).toBe(true);
      expect(label.strong).toBe(true);
    }
  });

  it("puts procedures on their own row below the plain visits", () => {
    const lane = fullTimeline().lanes.find((l) => l.key === "visits")!;
    const layout = layoutLane({ lane, top: 0 }, window, scale, opts);
    expect(
      layout.points
        .filter((p) => p.item.kind === "visit")
        .every((p) => p.row === 0),
    ).toBe(true);
    expect(
      layout.points
        .filter((p) => p.item.kind === "procedure")
        .every((p) => p.row === 1),
    ).toBe(true);
    expect(layout.labels.map((l) => l.text)).toContain("Darmspiegelung");
  });
});

describe("label collision avoidance", () => {
  // 1440 full, 1440 with the docked day panel (~700), a laptop and a
  // narrow tablet column.
  for (const width of [1180, 940, 700, 520]) {
    it(`never overlaps two labels or runs past the edge at ${width} px`, () => {
      const layout = layoutAt(width);
      expect(layout.lanes.flatMap(boxes).length).toBeGreaterThan(0);
      for (const lane of layout.lanes) {
        const list = boxes(lane);
        for (const box of list) {
          expect(box.a).toBeGreaterThanOrEqual(layout.scale.x0);
          expect(box.b).toBeLessThanOrEqual(layout.scale.x1);
        }
        for (let i = 0; i < list.length; i++) {
          for (let j = i + 1; j < list.length; j++) {
            const a = list[i];
            const b = list[j];
            if (a.y !== b.y) continue;
            const overlap = a.a < b.b && b.a < a.b;
            expect(overlap, `${a.text} / ${b.text}`).toBe(false);
          }
        }
      }
    });
  }

  it("never puts a label over a bar of its own row", () => {
    const layout = layoutAt(940);
    for (const lane of layout.lanes) {
      for (const label of lane.labels) {
        // Labels on a bar's line sit at y + 4; above-labels at y - 7.
        const onLine = lane.spans.filter((s) => s.y + 4 === label.y);
        for (const s of onLine) {
          const b = label.x + estimateTextWidth(label.text);
          const overlap = label.x < s.xEnd && s.xStart < b;
          expect(overlap, `${label.text} over ${s.item.label}`).toBe(false);
        }
      }
    }
  });

  it("drops labels rather than squeezing them when the panel narrows the card", () => {
    const wide = layoutAt(1180).lanes.reduce((n, l) => n + l.labels.length, 0);
    const narrow = layoutAt(520).lanes.reduce((n, l) => n + l.labels.length, 0);
    expect(narrow).toBeLessThan(wide);
    expect(narrow).toBeGreaterThan(0);
  });
});

describe("layoutTimeline", () => {
  it("leaves an empty lane out entirely", () => {
    const layout = layoutAt(1180);
    expect(layout.lanes.map((l) => l.key)).not.toContain("labs");
    expect(layout.lanes.map((l) => l.key)).toEqual([
      "life",
      "illness",
      "allergies",
      "medications",
      "vaccinations",
      "visits",
      "documents",
    ]);
  });

  it("stacks lanes without gaps and puts the value lines below", () => {
    const layout = layoutAt(1180);
    for (let i = 1; i < layout.lanes.length; i++) {
      expect(layout.lanes[i].top).toBe(
        layout.lanes[i - 1].top + layout.lanes[i - 1].height,
      );
    }
    const last = layout.lanes.at(-1)!;
    expect(layout.seriesTop).toBeGreaterThan(last.top + last.height);
    expect(layout.series).toHaveLength(3);
  });
});

describe("layoutSeries", () => {
  const window = { from: "2025-10-01", to: "2026-10-31" };
  const scale = createScale(window, 164, 1200);
  const [bp] = layoutSeries(
    fullTimeline().series.slice(0, 1),
    0,
    window,
    scale,
    "month",
  );

  it("keeps every month with a reading as a point, and invents none", () => {
    expect(bp.points.map((p) => p.t)).toEqual([
      "2025-10-01",
      "2025-11-01",
      "2025-12-01",
      "2026-01-01",
      "2026-03-01",
      "2026-07-01",
    ]);
    expect(bp.points.map((p) => p.mean)).toEqual([
      127, 128, 130, 129, 133, 131,
    ]);
    expect(bp.latest).toBe(131);
  });

  it("draws the run solid, bridges one missing month dashed, and breaks at three", () => {
    const [oct, , , jan, mar, jul] = bp.points;
    const at = (p: { x: number; y: number }) =>
      `${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
    // One solid run, October to January.
    expect(bp.path.match(/M/g)).toHaveLength(1);
    expect(bp.path.startsWith(`M${at(oct)}`)).toBe(true);
    expect(bp.path.endsWith(`L${at(jan)}`)).toBe(true);
    // February is missing: one dashed stroke from January to March, with no
    // vertex between them.
    expect(bp.bridges).toBe(`M${at(jan)}L${at(mar)}`);
    // April to June are missing: July joins nothing.
    expect(bp.path).not.toContain(at(jul));
    expect(bp.bridges).not.toContain(at(jul));
  });

  it("draws a bucket of fewer than three readings hollow", () => {
    expect(bp.points.map((p) => [p.t, p.thin])).toEqual([
      ["2025-10-01", false],
      ["2025-11-01", false],
      ["2025-12-01", false],
      ["2026-01-01", false],
      ["2026-03-01", true],
      ["2026-07-01", true],
    ]);
  });

  it("bridges at most one missing quarter and four missing weeks", () => {
    const quarter = (points: Array<[string, number]>) =>
      layoutSeries(
        [
          {
            key: "WEIGHT",
            unit: "kg",
            points: points.map(([t, mean]) => ({ t, mean, count: 5 })),
          },
        ],
        0,
        { from: "2020-01-01", to: "2026-12-31" },
        createScale({ from: "2020-01-01", to: "2026-12-31" }, 164, 1200),
        "quarter",
      )[0];
    // Q1, then Q3: one missing quarter, bridged.
    expect(
      quarter([
        ["2024-01-01", 80],
        ["2024-07-01", 81],
      ]).bridges,
    ).not.toBe("");
    // Q1, then Q4: two missing quarters, broken; each point still drawn.
    const broken = quarter([
      ["2024-01-01", 80],
      ["2024-10-01", 81],
    ]);
    expect(broken.bridges).toBe("");
    expect(broken.path).toBe("");
    expect(broken.points).toHaveLength(2);

    const weeks = (second: string) =>
      layoutSeries(
        [
          {
            key: "WEIGHT",
            unit: "kg",
            points: [
              { t: "2026-01-05", mean: 80, count: 3 },
              { t: second, mean: 81, count: 3 },
            ],
          },
        ],
        0,
        { from: "2026-01-01", to: "2026-03-31" },
        createScale({ from: "2026-01-01", to: "2026-03-31" }, 164, 1200),
        "week",
      )[0];
    // Mondays: four missing weeks bridged, five broken.
    expect(weeks("2026-02-09").bridges).not.toBe("");
    expect(weeks("2026-02-16").bridges).toBe("");
  });

  it("keeps a lone point visible", () => {
    const [weight] = layoutSeries(
      fullTimeline().series.slice(2, 3),
      0,
      window,
      scale,
      "month",
    );
    expect(weight.path).toBe("");
    expect(weight.bridges).toBe("");
    expect(weight.points).toHaveLength(1);
  });

  it("keeps an empty series as a row without a line", () => {
    const early = { from: "2019-01-01", to: "2019-12-31" };
    const [empty] = layoutSeries(
      fullTimeline().series.slice(0, 1),
      0,
      early,
      createScale(early, 164, 1200),
      "month",
    );
    expect(empty.path).toBe("");
    expect(empty.points).toEqual([]);
    expect(empty.latest).toBeNull();
  });
});

describe("interaction", () => {
  it("snaps a click near a mark to the mark's date", () => {
    const layout = layoutAt(1180);
    const visits = layout.lanes.find((l) => l.key === "visits")!;
    const visit = visits.points.find((p) => p.item.id === "v-4")!;
    expect(dateAtPointer(layout, visit.x + 3, visit.y + 2)).toBe("2026-01-03");
  });

  it("falls back to the day under the pointer", () => {
    const layout = layoutAt(1180);
    const x = layout.scale.xMid("2023-06-15");
    expect(dateAtPointer(layout, x, layout.height - 2)).toBe("2023-06-15");
  });

  it("steps a day, a month or a year with the zoom, never into the future", () => {
    expect(stepSelection("2026-01-03", 1, "quarter", TODAY, "2019-01-01")).toBe(
      "2026-01-04",
    );
    expect(stepSelection("2026-01-03", -1, "year", TODAY, "2019-01-01")).toBe(
      "2025-12-03",
    );
    expect(stepSelection("2026-01-03", -1, "all", TODAY, "2019-01-01")).toBe(
      "2025-01-03",
    );
    expect(stepSelection("2026-10-01", 1, "year", TODAY, "2019-01-01")).toBe(
      TODAY,
    );
    expect(stepSelection("2019-02-01", -1, "all", TODAY, "2019-01-01")).toBe(
      "2019-01-01",
    );
  });

  it("names what happens, starts, ends or runs through the month, not the backdrop", () => {
    const entries = itemsInPeriod(
      fullTimeline().lanes,
      "2026-01-01",
      "2026-01-31",
      TODAY,
    );
    const ids = entries.map((e) => e.item.id);
    // The winter course is named by its medication, once.
    expect(ids).toEqual(["ill-5", "vit-d", "v-4"]);
    // The winter course neither starts nor ends in January: it runs through.
    expect(entries.find((e) => e.item.id === "vit-d")?.through).toBe(true);
    expect(entries.find((e) => e.item.id === "ill-5")?.through).toBe(false);
    // Open since 2019 and 2018: the backdrop of every month, left out.
    expect(ids).not.toContain("ill-chronic");
    expect(ids).not.toContain("al-1");
    // An open period that starts in the month is named.
    const march2019 = itemsInPeriod(
      fullTimeline().lanes,
      "2019-03-01",
      "2019-03-31",
      TODAY,
    );
    expect(march2019.map((e) => e.item.id)).toContain("ill-chronic");
  });

  it("selects the newest bucket the bar has something for, never a document-only one", () => {
    const timeline = fullTimeline();
    const all = timeline.range;
    // The newest value (July's systolic mean) beats the older entries.
    expect(latestDataDate(timeline, TODAY, all)).toBe("2026-07-01");
    // A later document does not count: the bar does not list documents,
    // so selecting its month would open on "No entries".
    const withDocument = {
      ...timeline,
      lanes: timeline.lanes.map((lane) =>
        lane.key === "documents"
          ? {
              ...lane,
              items: [
                ...lane.items,
                item({ id: "doc-late", kind: "document", start: "2026-08-20" }),
              ],
            }
          : lane,
      ),
    };
    expect(latestDataDate(withDocument, TODAY, all)).toBe("2026-07-01");
    expect(
      latestDataDate(withDocument, TODAY, {
        from: "2026-08-01",
        to: "2026-10-31",
      }),
    ).toBeNull();
    // Inside a window, a closed period running past its end counts up to
    // the window's last day, and whatever is selected the bar names it.
    const window = { from: "2025-11-01", to: "2026-01-31" };
    const day = latestDataDate(timeline, TODAY, window)!;
    expect(day).toBe("2026-01-31");
    expect(
      itemsInPeriod(timeline.lanes, "2026-01-01", "2026-01-31", TODAY).length,
    ).toBeGreaterThan(0);
  });
});

describe("label room (v1.42 final)", () => {
  it("puts a long value-line name on two lines instead of cutting it", () => {
    const width = 164 - 12 - 16;
    expect(seriesNameLines("Gewicht", width, 13)).toEqual(["Gewicht"]);
    const lines = seriesNameLines("Blood pressure sys.", width, 13);
    expect(lines).toEqual(["Blood pressure", "sys."]);
    for (const line of lines) {
      expect(estimateTextWidth(line, 13)).toBeLessThanOrEqual(width);
    }
    // Two lines are the most; the second is cut when even two do not hold it.
    const long = seriesNameLines(
      "Walking heart rate average over the whole day",
      width,
      13,
    );
    expect(long).toHaveLength(2);
    expect(long[1].endsWith("…")).toBe(true);
  });

  it("names a closed period right of its own bar when nothing follows it", () => {
    const occ = new LineOccupancy();
    occ.add("1:on", 100, 200);
    expect(placeText(occ, "1:on", 206, "Away", 1000, 4)).toBe("Away");
  });

  it("keeps a gap before the next mark, cuts a name short, or leaves it out", () => {
    const occ = new LineOccupancy();
    occ.add("0:on", 200, 210);
    // Whole: ends a full gap before the mark at 200.
    expect(placeText(occ, "0:on", 100, "abcd", 1000)).toBe("abcd");
    const occ2 = new LineOccupancy();
    occ2.add("0:on", 200, 210);
    const cut = placeText(occ2, "0:on", 100, "a long label that runs on", 1000);
    expect(cut?.endsWith("…")).toBe(true);
    expect(100 + estimateTextWidth(cut!)).toBeLessThanOrEqual(
      200 - NEIGHBOUR_GAP,
    );
    // No room for even a few characters: no label at all.
    const occ3 = new LineOccupancy();
    occ3.add("0:on", 120, 130);
    expect(placeText(occ3, "0:on", 100, "a long label", 1000)).toBeNull();
  });

  it("keeps a medication's name above its bar clear of the bar's arrow", () => {
    const window = { from: "2026-07-11", to: "2026-10-09" };
    const scale = createScale(window, 164, 700);
    const lane = layoutLane(
      {
        lane: {
          key: "medications",
          items: [
            item({
              id: "mg",
              group: "mg",
              kind: "medication",
              // Started late in the window: a short bar near today.
              start: "2026-09-20",
              open: true,
              startKnown: false,
              label: "Magnesium",
              sub: "400mg",
            }),
          ],
        },
        top: 0,
      },
      window,
      scale,
      { words: WORDS, startMissing: "Startdatum fehlt", today: "2026-10-09" },
    );
    const bar = lane.spans[0];
    expect(lane.labels.length).toBeGreaterThan(0);
    for (const label of lane.labels) {
      const right = label.x + estimateTextWidth(label.text);
      // Above the bar it ends before the arrow head; beside it, it starts
      // after it.
      if (label.y < bar.y) expect(right).toBeLessThanOrEqual(bar.xEnd - 2);
      else expect(label.x >= bar.xEnd + 7 || right <= bar.xStart).toBe(true);
    }
  });

  it("never lets two names of one band overlap, on a row or across two", () => {
    for (const width of [390, 700, 1100, 1600]) {
      const layout = layoutAt(width);
      expect(layout.lanes.flatMap(boxes).length).toBeGreaterThan(0);
      for (const lane of layout.lanes) {
        // Two names closer than a text line apart vertically share a band
        // (a row's names and the names above the next row's bars): they
        // must not overlap sideways either.
        const all = boxes(lane);
        for (let i = 0; i < all.length; i++) {
          for (let j = i + 1; j < all.length; j++) {
            const p = all[i];
            const q = all[j];
            if (Math.abs(p.y - q.y) >= 12) continue;
            expect(p.b <= q.a || q.b <= p.a).toBe(true);
          }
        }
      }
    }
  });

  it("names a life event without its category glued on", () => {
    const life = fullTimeline().lanes.find((l) => l.key === "life")!;
    for (const entry of life.items) {
      const words = WORDS(entry);
      expect(words.sub).toBeNull();
      expect(itemLine(entry, WORDS, "")).toBe(entry.label);
    }
  });
});

describe("layoutSeries, a symptom line (#981)", () => {
  const window = { from: "2026-01-01", to: "2026-06-30" };
  const scale = createScale(window, 164, 1200);
  const lay = (points: Array<{ t: string; mean: number; count: number }>) =>
    layoutSeries(
      [{ key: "symptom:sd1", unit: null, points }],
      0,
      window,
      scale,
      "month",
    )[0];

  it("sits on the fixed 0 to 10 scale, whatever the window holds", () => {
    const quiet = lay([
      { t: "2026-01-01", mean: 2, count: 4 },
      { t: "2026-02-01", mean: 3, count: 1 },
    ]);
    const loud = lay([
      { t: "2026-01-01", mean: 2, count: 4 },
      { t: "2026-02-01", mean: 9, count: 5 },
    ]);
    // The same mean lands on the same height in both rows.
    expect(quiet.points[0].y).toBe(loud.points[0].y);
    // 0 and 10 are inside the row, 5 halfway between them.
    const mid = lay([{ t: "2026-01-01", mean: 5, count: 3 }]).points[0].y;
    const top = lay([{ t: "2026-01-01", mean: 10, count: 3 }]).points[0].y;
    const bottom = lay([{ t: "2026-01-01", mean: 0, count: 3 }]).points[0].y;
    expect(top).toBeLessThan(mid);
    expect(mid).toBeLessThan(bottom);
    expect(mid).toBeCloseTo((top + bottom) / 2, 5);
    expect(top).toBeGreaterThan(quiet.top);
    expect(bottom).toBeLessThan(quiet.top + quiet.height);
  });

  it("draws a mean resting on fewer than three days hollow", () => {
    const line = lay([
      { t: "2026-01-01", mean: 4, count: 2 },
      { t: "2026-02-01", mean: 4, count: 3 },
    ]);
    expect(line.points.map((p) => p.thin)).toEqual([true, false]);
  });
});
