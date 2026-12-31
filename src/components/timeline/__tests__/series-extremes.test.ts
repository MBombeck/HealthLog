/** Where the numbers at a line's highest and lowest point stand. */
import { describe, expect, it } from "vitest";

import type { TimelineSeries } from "@/lib/day/contract";
import { numberPair } from "@/lib/i18n/number-pair";

import { EXTREME_FONT_SIZE, extremeLabels } from "../series-extremes";
import { layoutSeries } from "../series-geometry";
import { dayKey, dayNumber } from "../timeline-dates";
import { estimateTextWidth } from "../label-text";
import { createScale } from "../timeline-geometry";

const FROM = "2026-01-05";
const X0 = 100;

/** Weekly means as the chart lays them out, one row per list. */
function rows(lists: (number | null)[][], x1 = 900) {
  const weeks = Math.max(...lists.map((l) => l.length));
  const window = { from: FROM, to: dayKey(dayNumber(FROM) + weeks * 7 - 1) };
  const series: TimelineSeries[] = lists.map((means, row) => ({
    key: `S${row}`,
    unit: "x",
    points: means.flatMap((mean, i) =>
      mean === null
        ? []
        : [{ t: dayKey(dayNumber(FROM) + i * 7), mean, count: 5 }],
    ),
  }));
  const scale = createScale(window, X0, x1);
  return layoutSeries(series, 0, window, scale, "week").map((row) => ({
    row,
    labels: extremeLabels(row, (a, b) => numberPair(a, b, 0, String), X0, x1),
  }));
}

const box = (l: { x: number; y: number; text: string }) => ({
  x1: l.x,
  x2: l.x + estimateTextWidth(l.text, EXTREME_FONT_SIZE),
  y1: l.y - 8,
  y2: l.y,
});

describe("extremeLabels", () => {
  it("puts the highest above its point and the lowest below", () => {
    const [{ row, labels }] = rows([[128, 135, 130, 121, 127]]);
    expect(labels.map((l) => [l.which, l.text])).toEqual([
      ["high", "135"],
      ["low", "121"],
    ]);
    expect(labels[0].y).toBeLessThan(row.points[1].y);
    expect(box(labels[1]).y1).toBeGreaterThan(row.points[3].y);
  });

  it("takes the latest of equal peaks", () => {
    const [{ labels }] = rows([[120, 135, 121, 135, 125]]);
    expect(labels[0].t).toBe("2026-01-26");
  });

  it("says nothing on a level line, a single point and an empty one", () => {
    expect(rows([[80, 80.2, 79.9]])[0].labels).toEqual([]);
    expect(rows([[80]])[0].labels).toEqual([]);
    expect(rows([[null, null]])[0].labels).toEqual([]);
  });

  it("stays inside the plot at its edges", () => {
    const [{ labels }] = rows([[140, 120, 121, 100, 122]], 150);
    expect(labels).toHaveLength(2);
    for (const label of labels) {
      expect(box(label).x1).toBeGreaterThanOrEqual(X0);
      expect(box(label).x2).toBeLessThanOrEqual(150);
    }
  });

  it("leaves out the newest point, whose value stands beside the name", () => {
    const [{ labels }] = rows([[128, 135, 130, 127, 121]]);
    expect(labels.map((l) => l.text)).toEqual(["135"]);
  });

  it("never touches a point, the line, the other number or another row", () => {
    // Deterministic noise, from roomy to far too narrow.
    let seed = 7;
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let shown = 0;
    // Counted, not asserted one by one: that alone took the test past 5 s.
    let touches = 0;
    let overlaps = 0;
    for (const x1 of [900, 400, 220, 150]) {
      for (let run = 0; run < 60; run++) {
        const lists = Array.from({ length: 3 }, () =>
          Array.from({ length: 14 }, () =>
            next() < 0.15 ? null : 100 + next() * 60,
          ),
        );
        const laid = rows(lists, x1);
        const boxes = laid.flatMap(({ row, labels }) => {
          for (const label of labels) {
            shown++;
            const b = box(label);
            for (let i = 0; i < row.points.length; i++) {
              const p = row.points[i];
              const q = row.points[i + 1] ?? p;
              for (let s = 0; s <= 50; s++) {
                const x = p.x + ((q.x - p.x) * s) / 50;
                const y = p.y + ((q.y - p.y) * s) / 50;
                const inside =
                  x > b.x1 && x < b.x2 && y > b.y1 + 0.01 && y < b.y2 - 0.01;
                if (inside) touches++;
              }
            }
          }
          return labels.map(box);
        });
        boxes.forEach((a, i) =>
          boxes.slice(i + 1).forEach((b) => {
            const apart =
              a.x2 <= b.x1 || b.x2 <= a.x1 || a.y2 <= b.y1 || b.y2 <= a.y1;
            if (!apart) overlaps++;
          }),
        );
      }
    }
    expect({ touches, overlaps }).toEqual({ touches: 0, overlaps: 0 });
    expect(shown).toBeGreaterThan(200);
  });
});
