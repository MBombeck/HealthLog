import { Smile } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { readSource } from "@/__tests__/helpers/source-files";
import { ChartCardTitle } from "@/components/charts/chart-card-title";

/**
 * Every card in the dashboard's chart row titles itself at one size.
 *
 * The metric charts titled themselves through a hand-rolled compact `<h2>`
 * while the mood and compliance charts used the full-size `TileHeader`, so on
 * one dashboard "Stimmung" read a size larger than "Körperfett" or "Schlaf".
 * The chart cards now share `ChartCardTitle`, and the non-chart cards in the
 * row use the same compact `TileHeader`. This guard reads the card list in
 * `chart-tiles.tsx`, so a card added there without a mapping below fails.
 */

/** Source without comments, so a comment that names a tag does not count. */
const code = (rel: string, anchor: string) =>
  readSource(rel, anchor)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

/** Chart cards: the title comes from `ChartCardTitle`, nothing else. */
const CHART_CARDS: Record<string, string> = {
  metricChart: "src/components/charts/health-chart/chart-header.tsx",
  MoodChart: "src/components/charts/mood-chart.tsx",
  MedicationComplianceChart:
    "src/components/charts/medication-compliance-chart.tsx",
};

/** Non-chart cards in the row: the compact `TileHeader`, as an h2. */
const TILE_CARDS: Record<string, string> = {
  VorsorgeDashboardCard:
    "src/components/measurement-reminders/vorsorge-dashboard-card.tsx",
  RecentAchievementsCard:
    "src/components/gamification/recent-achievements-card.tsx",
  RecentWorkoutsTile: "src/components/dashboard/recent-workouts-tile.tsx",
};

/** What each file must still carry for a read of it to mean anything. */
const ANCHOR: Record<string, string> = {
  metricChart: "export function HealthChartHeader",
};

const RAW_HEADING = /<h[1-6][\s>]|<CardTitle\b/;

function chartRowCards(): { names: string[]; source: string } {
  const src = code(
    "src/components/dashboard/tiles/chart-tiles.tsx",
    "export const CHART_TILES",
  );
  const start = src.indexOf("export const CHART_TILES");
  const end = src.indexOf("export function visibleChartTiles");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const source = src.slice(start, end);
  const names = new Set(
    [...source.matchAll(/<([A-Z]\w*)\b/g)].map((match) => match[1]),
  );
  if (/\bmetricChart\(/.test(source)) names.add("metricChart");
  return { names: [...names].sort(), source };
}

describe("dashboard chart-row card titles", () => {
  it("knows every card the chart row renders", () => {
    const { names } = chartRowCards();
    expect(names.length).toBeGreaterThan(0);
    expect(names).toEqual(
      [...Object.keys(CHART_CARDS), ...Object.keys(TILE_CARDS)].sort(),
    );
  });

  it.each(Object.entries(CHART_CARDS))(
    "%s titles its card through ChartCardTitle",
    (name, file) => {
      const src = code(file, ANCHOR[name] ?? `export function ${name}`);
      expect(src).toMatch(/<ChartCardTitle\b/);
      expect(src).not.toMatch(/<TileHeader\b/);
      expect(src).not.toMatch(RAW_HEADING);
    },
  );

  it("mounts the dashboard charts without a page glyph", () => {
    const { source } = chartRowCards();
    expect(source).not.toMatch(/\btitleIcon\b/);
  });

  it.each(Object.entries(TILE_CARDS))(
    "%s uses the compact h2 TileHeader",
    (name, file) => {
      const src = code(file, ANCHOR[name] ?? `export function ${name}`);
      const headers = [
        ...src.matchAll(/<TileHeader\b([\s\S]*?)(?:right=|\/>)/g),
      ];
      expect(headers.length).toBeGreaterThan(0);
      for (const [, props] of headers) {
        expect(props).toMatch(/size="sm"/);
        expect(props).toMatch(/titleAs="h2"/);
      }
      expect(src).not.toMatch(RAW_HEADING);
    },
  );

  it("renders the compact title at the compact TileHeader size", () => {
    const compact = renderToStaticMarkup(<ChartCardTitle title="Stimmung" />);
    expect(compact).toMatch(
      /<div data-slot="tile-header"[^>]*><h2 data-slot="card-title"[^>]*class="[^"]*\btext-sm\b[^"]*">Stimmung<\/h2><\/div>/,
    );
    const page = renderToStaticMarkup(
      <ChartCardTitle title="Stimmung" icon={Smile} />,
    );
    expect(page).toMatch(/data-slot="tile-header"/);
    expect(page).toMatch(/\btext-base\b/);
  });
});
