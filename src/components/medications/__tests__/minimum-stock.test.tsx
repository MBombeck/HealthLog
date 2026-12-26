/**
 * The standing notice of a medication's own minimum stock (#2248): the line
 * on the card and the row in the supply summary. Whether the stock is short
 * is the server's answer (`belowMinimumStock`); these surfaces show it.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { useSupplyNotice } from "@/components/medications/card-parts/supply-notice";
import { MinimumStockRow } from "@/components/medications/sections/minimum-stock-row";
import { I18nProvider } from "@/lib/i18n/context";

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider initialLocale="en">{node}</I18nProvider>
    </QueryClientProvider>,
  );
}

const THRESHOLDS = { lowStockRunwayDays: 7, reorderLeadDays: 10 };

function Line(props: Parameters<typeof useSupplyNotice>[0]) {
  return <>{useSupplyNotice(props, THRESHOLDS) ?? "nothing"}</>;
}

describe("the card's supply line", () => {
  const asNeeded = { asNeeded: true, runwayDays: null, schedules: [] };

  it("names the doses left while they are below the minimum, down to none", () => {
    const line = (stockDosesRemaining: number, belowMinimumStock?: boolean) =>
      render(
        <Line {...asNeeded} {...{ stockDosesRemaining, belowMinimumStock }} />,
      );
    expect(line(3, true)).toBe("Supply: 3 doses");
    expect(line(0, true)).toBe("Supply: 0 doses");
    expect(line(6, false)).toBe("nothing");
    // An answer without the field, from the cache of an older version.
    expect(line(1)).toBe("nothing");
  });

  it("keeps the days of a scheduled medication where both apply", () => {
    const line = (runwayDays: number) =>
      render(
        <Line
          schedules={[]}
          runwayDays={runwayDays}
          stockDosesRemaining={runwayDays}
          belowMinimumStock
        />,
      );
    expect(line(5)).toContain("5 days");
    expect(line(30)).toBe("Supply: 30 doses");
  });
});

describe("the supply summary's minimum row", () => {
  const row = (minimumStockDoses: number | null, belowMinimumStock: boolean) =>
    render(
      <MinimumStockRow
        medicationId="med-1"
        {...{ minimumStockDoses, belowMinimumStock }}
      />,
    );

  it("shows the minimum, and the notice only while short", () => {
    expect(row(null, false)).toContain("No minimum stock set");
    expect(row(6, false)).toContain("Minimum stock: 6 doses");
    expect(row(6, false)).not.toContain("inventory-below-minimum");
    expect(row(6, true)).toContain("inventory-below-minimum");
  });
});
