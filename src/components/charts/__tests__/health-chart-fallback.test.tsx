import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";
import { HealthChartFallback } from "../health-chart/chart-fallback";

/**
 * The loading body stands in the painted chart's exact box, legend included.
 * A two-series chart's legend is known before its data; left out of the
 * loading body, the card grew by the legend's row when the data landed.
 */
const legend = <ul data-slot="chart-legend" />;

function render(
  state: "loading" | "error" | "empty",
  extra: { mini?: boolean } = {},
) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <HealthChartFallback
        state={state}
        mini={extra.mini ?? false}
        heightClass="h-[240px]"
        dayLinks
        dataTable
        error={null}
        title="Blood pressure"
        legend={legend}
        onRetry={() => {}}
      />
    </I18nProvider>,
  );
}

describe("<HealthChartFallback>", () => {
  it("draws the legend while loading, between the day rug and the table", () => {
    const html = render("loading");
    const rug = html.indexOf('class="h-3"');
    const at = html.indexOf('data-slot="chart-legend"');
    const table = html.indexOf('class="h-11"');
    expect(rug).toBeGreaterThan(-1);
    expect(at).toBeGreaterThan(rug);
    expect(table).toBeGreaterThan(at);
  });

  it("leaves the legend out of the mini, error and empty bodies", () => {
    expect(render("loading", { mini: true })).not.toContain("chart-legend");
    expect(render("error")).not.toContain("chart-legend");
    expect(render("empty")).not.toContain("chart-legend");
  });
});
