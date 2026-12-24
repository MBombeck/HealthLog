import { describe, expect, it } from "vitest";

import { readSource } from "@/__tests__/helpers/source-files";

import {
  CHART_CAPABLE_WIDGET_IDS,
  isChartCapableWidget,
} from "@/components/dashboard/dashboard-gates";
import { CHART_TILES } from "@/components/dashboard/tiles/chart-tiles";

/**
 * Issue #1830 — the Settings list offered a chart switch on every widget row
 * while only some widgets have a chart-row card, so the flag was stored and
 * read by nothing. The capability now lives in one list in
 * `dashboard-gates.ts`. These guards keep that list equal to the cards the
 * dashboard draws, and keep both sides reading it from that one module.
 */

describe("chart-capable widget ids", () => {
  it("equal the widgets of the dashboard's chart-row cards", () => {
    const drawn = [...new Set(CHART_TILES.map((tile) => tile.widget))].sort();
    expect(drawn.length).toBeGreaterThan(0);
    expect([...CHART_CAPABLE_WIDGET_IDS].sort()).toEqual(drawn);
  });

  it("answer per id from that list", () => {
    for (const id of CHART_CAPABLE_WIDGET_IDS) {
      expect(isChartCapableWidget(id)).toBe(true);
    }
    for (const id of ["glucose", "hrv", "bpInTarget", "bmi"]) {
      expect(isChartCapableWidget(id)).toBe(false);
    }
  });

  it("are read by the dashboard and the Settings list from the same module", () => {
    const chartTiles = readSource(
      "src/components/dashboard/tiles/chart-tiles.tsx",
      "export const CHART_TILES",
    );
    expect(chartTiles).toMatch(
      /import\s+type\s*\{\s*ChartCapableWidgetId\s*\}\s*from\s*"@\/components\/dashboard\/dashboard-gates"/,
    );
    expect(chartTiles).toMatch(/widget:\s*ChartCapableWidgetId;/);

    const widgetLists = readSource(
      "src/components/settings/dashboard-layout/widget-lists.tsx",
      ["function WidgetSwitches", 'slot="widget-chart-switch"'],
    );
    expect(widgetLists).toMatch(
      /import\s*\{\s*isChartCapableWidget\s*\}\s*from\s*"@\/components\/dashboard\/dashboard-gates"/,
    );
    // Every chart switch sits behind the capability: one switch element,
    // in the one place that asks `hasChart`, which is always the shared
    // capability check.
    const switches = widgetLists.match(/slot="widget-chart-switch"/g);
    expect(switches).toHaveLength(1);
    const cell = widgetLists.slice(
      widgetLists.indexOf("function WidgetSwitches"),
    );
    expect(cell).toMatch(/switches\.hasChart\s*\?/);
    const hasChart = widgetLists.match(/hasChart:\s*([^,\n]+),/g) ?? [];
    expect(hasChart.length).toBeGreaterThan(0);
    for (const line of hasChart) {
      expect(line).toMatch(/hasChart:\s*isChartCapableWidget\(widget\.id\),/);
    }
    // No second id list on the Settings side.
    expect(widgetLists).not.toMatch(/CHART_CAPABLE|"vorsorge"|"medications"/);
  });
});
