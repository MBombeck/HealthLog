import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";
import { ComplianceHeatmap, complianceDayColor } from "../compliance-heatmap";

/**
 * Medication-compliance heatmap day cells are
 * pointer-only SVG `<rect>`s. The keyboard/screen-reader path to the
 * per-day values is the data table under the grid (v1.42: the same
 * `ChartDataTable` every day-linked chart carries, collapsed until asked
 * for), not focusable rects (a cell subtree nested under the SVG's
 * `role="img"` is pruned from the a11y tree, and per-cell tab stops would
 * flood the keyboard order). This pins that table, each row's date as a link
 * to its day, the aggregate `role="img"` summary, and that the rects stay a
 * pure pointer affordance.
 */
// The grid window is the last `days` days ending today, so seed relative
// dates (UTC-sliced, matching the component) rather than fixed ones that
// would slide out of the window over time.
const dayKey = (offset: number) =>
  new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
const D0 = dayKey(0);
const D1 = dayKey(1);
const D2 = dayKey(2);

function render() {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <ComplianceHeatmap
        dailyCompliance={{
          [D0]: { expected: 2, taken: 2, skipped: 0 },
          [D1]: { expected: 2, taken: 1, skipped: 1 },
          [D2]: { expected: 2, taken: 1, skipped: 0 },
        }}
        days={14}
      />
    </I18nProvider>,
  );
}

describe("<ComplianceHeatmap> — keyboard-reachable day values", () => {
  it("keeps the aggregate role=img summary on the SVG", () => {
    const html = render();
    expect(html).toMatch(/<svg[^>]*role="img"[^>]*aria-label="[^"]+"/);
  });

  it("keeps the day cells a pure pointer affordance (no tab stops)", () => {
    const html = render();
    const rectMatches = html.match(/<rect\b[^>]*>/g) ?? [];
    expect(rectMatches.length).toBeGreaterThan(0);
    for (const rect of rectMatches) {
      expect(rect).not.toContain("tabindex");
    }
  });

  it("exposes each active day, and its day, through the data table", () => {
    const html = render();
    const table = html.match(
      /<div[^>]*data-slot="chart-data-table"[^>]*>([\s\S]*?)<\/table>/,
    );
    expect(table).not.toBeNull();
    // One row per day that had a scheduled or taken dose — the three seeded.
    const rows = table![1].match(/data-slot="chart-data-table-row"/g) ?? [];
    expect(rows.length).toBe(3);
    // Taken, expected and the rate, per day. A skipped dose is not in the
    // rate, as on the medication card: D1 (one taken, one skipped) is 100 %.
    expect(table![1].match(/100 %/g)?.length).toBe(2);
    expect(table![1]).toContain("50 %");
    // The expected column is the rate's own denominator: D1 reads 1 of 1,
    // not 1 of 2 beside its 100 %.
    const d1Row = table![1]
      .split("chart-data-table-row")
      .find((row) => row.includes(`data-day="${D1}"`));
    expect(d1Row?.match(/>(\d+)</g)).toEqual([">1<", ">1<"]);
    expect(table![1]).toContain(`data-day="${D0}"`);
    expect(table![1]).toContain(`data-day="${D1}"`);
  });
});

describe("complianceDayColor — missed means missed", () => {
  it("does not paint a day of skipped doses as missed", () => {
    expect(complianceDayColor({ expected: 2, taken: 0, skipped: 2 })).toBe(
      "var(--secondary)",
    );
    expect(
      complianceDayColor({
        expected: 1,
        taken: 0,
        skipped: 1,
        onTime: 0,
        late: 0,
        veryLate: 0,
      }),
    ).toBe("var(--secondary)");
  });

  it("paints a day with a dose neither taken nor skipped as missed", () => {
    expect(complianceDayColor({ expected: 2, taken: 0, skipped: 1 })).toBe(
      "var(--scale-low)",
    );
  });

  it("rates a taken-and-skipped day on the taken dose alone", () => {
    expect(complianceDayColor({ expected: 2, taken: 1, skipped: 1 })).toBe(
      "var(--scale-good)",
    );
  });
});
