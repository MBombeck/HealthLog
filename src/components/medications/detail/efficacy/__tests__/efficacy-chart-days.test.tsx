/**
 * A metric's point on the effect chart is a calendar day (`2026-12-04`), a
 * lab's the instant of its draw or the noon-UTC anchor of a stated date, and
 * an adherence point the instant a dose was due. Each is named, and a series
 * point opened, by its own day in every zone.
 */
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("next/navigation", () => ({
  usePathname: () => "/medications/m1",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => undefined, replace: () => undefined }),
}));

/** The position the stand-in chart labels, on the axis and in the tooltip. */
const hovered = vi.hoisted(() => ({ at: 0 }));

vi.mock("recharts", () => {
  type Slot = { children?: ReactNode };
  const Box = ({ children }: Slot) => <div>{children}</div>;
  const Nothing = () => null;
  return {
    ResponsiveContainer: Box,
    LineChart: Box,
    Line: Nothing,
    YAxis: Nothing,
    CartesianGrid: Nothing,
    ReferenceLine: Nothing,
    ReferenceArea: Nothing,
    ReferenceDot: Nothing,
    XAxis: ({ tickFormatter }: { tickFormatter: (v: number) => string }) => (
      <i data-tick={tickFormatter(hovered.at)} />
    ),
    Tooltip: ({ content }: { content: (props: object) => ReactNode }) => (
      <div data-tooltip="">
        {content({
          active: true,
          payload: [{ name: "x", value: 1, payload: { t: hovered.at } }],
        })}
      </div>
    ),
  };
});

import { I18nProvider } from "@/lib/i18n/context";

import { EfficacyChart } from "../efficacy-chart";

function rows(
  timezone: string,
  series: { t: string; value: number }[],
  dose?: string,
) {
  hovered.at = Date.parse(dose ?? series[0].t);
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider initialLocale="en">
        <EfficacyChart
          target={{ label: "Weight", unit: "kg", referenceBand: null, series }}
          startMs={null}
          doseChanges={[]}
          pauses={[]}
          adherence={dose ? [{ date: dose, rate: 100 }] : []}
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
    tick: html.match(/data-tick="([^"]+)"/)?.[1],
    tooltip: html.match(/data-tooltip.*?(\d{2}\/\d{2}\/\d{4})/)?.[1],
    days: [...html.matchAll(/day=(\d{4}-\d{2}-\d{2})/g)].map((m) => m[1]),
  };
}

describe("the effect chart's days", () => {
  it.each(["America/Los_Angeles", "Europe/Berlin", "Pacific/Auckland"])(
    "name and open the day of each point in %s",
    (timezone) => {
      const { labels, days, tick, tooltip } = rows(timezone, [
        { t: "2025-12-04", value: 80 },
        { t: "2025-12-05T12:00:00.000Z", value: 79 },
      ]);
      expect(new Set(labels)).toEqual(new Set(["12/04/2025", "12/05/2025"]));
      expect(new Set(days)).toEqual(new Set(["2025-12-04", "2025-12-05"]));
      expect(tick).toBe("12/04/2025");
      expect(tooltip).toBe("12/04/2025");
    },
  );

  // 00:00 UTC is four in the afternoon in Los Angeles, not a day's anchor.
  it.each(["2025-12-05T04:30:00.000Z", "2025-12-05T00:00:00.000Z"])(
    "reads a draw at %s in the reader's zone",
    (t) => {
      const { days, tick } = rows("America/Los_Angeles", [{ t, value: 80 }]);
      expect(new Set(days)).toEqual(new Set(["2025-12-04"]));
      expect(tick).toBe("12/04/2025");
    },
  );

  // An evening dose in New York is due at midnight UTC, one at midnight in
  // Auckland at noon UTC of the day before.
  it.each([
    ["America/New_York", "2025-07-02T00:00:00.000Z", "07/01/2025"],
    ["Pacific/Auckland", "2025-07-01T12:00:00.000Z", "07/02/2025"],
  ])("names the day a dose was due in %s", (timezone, dose, day) => {
    const { tick, tooltip } = rows(
      timezone,
      [{ t: "2025-06-20", value: 80 }],
      dose,
    );
    expect(tick).toBe(day);
    expect(tooltip).toBe(day);
  });
});
