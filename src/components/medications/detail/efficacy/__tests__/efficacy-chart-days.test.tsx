/**
 * A metric's point on the effect chart is a calendar day (`2026-12-04`), a
 * lab's the instant of its draw or the noon-UTC anchor of a stated date. Each
 * opens and names its own day in every zone. The day key used to be parsed as
 * UTC midnight and read back in the profile zone, so everywhere west of UTC
 * the point named the day before and its door opened that day.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("next/navigation", () => ({
  usePathname: () => "/medications/m1",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => undefined, replace: () => undefined }),
}));

import { I18nProvider } from "@/lib/i18n/context";

import { EfficacyChart } from "../efficacy-chart";

function rows(timezone: string, series: { t: string; value: number }[]) {
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider initialLocale="en">
        <EfficacyChart
          target={{ label: "Weight", unit: "kg", referenceBand: null, series }}
          startMs={null}
          doseChanges={[]}
          pauses={[]}
          adherence={[]}
          timezone={timezone}
          startLabel="Start"
          adherenceLabel="Adherence"
          typicalRangeLabel="Typical"
        />
      </I18nProvider>
    </QueryClientProvider>,
  );
  return {
    labels: [...html.matchAll(/\d{2}\/\d{2}\/\d{4}/g)].map((m) => m[0]),
    days: [...html.matchAll(/day=(\d{4}-\d{2}-\d{2})/g)].map((m) => m[1]),
  };
}

describe("the effect chart's days", () => {
  it.each(["America/Los_Angeles", "Europe/Berlin", "Pacific/Auckland"])(
    "name and open the day of each point in %s",
    (timezone) => {
      const { labels, days } = rows(timezone, [
        { t: "2025-12-04", value: 80 },
        { t: "2025-12-05T12:00:00.000Z", value: 79 },
      ]);
      expect(new Set(labels)).toEqual(new Set(["12/04/2025", "12/05/2025"]));
      expect(new Set(days)).toEqual(new Set(["2025-12-04", "2025-12-05"]));
    },
  );

  it("reads a draw with its time of day in the reader's zone", () => {
    const { days } = rows("America/Los_Angeles", [
      { t: "2025-12-05T04:30:00.000Z", value: 80 },
    ]);
    expect(new Set(days)).toEqual(new Set(["2025-12-04"]));
  });
});
