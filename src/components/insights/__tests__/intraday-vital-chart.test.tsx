/**
 * The intraday chart on the SpO2 and HRV pages: the pulse chart with
 * `metric`, reading the day of its kind, titled for its readings, and saying
 * so when the day has too few.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { I18nProvider } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { timezone: "UTC" }, isAuthenticated: true }),
}));

import { IntradayPulseChart } from "../intraday-pulse-chart";

const DAY = "2026-12-03";

function render(
  metric: "spo2" | "hrv" | "pulse",
  data: unknown,
): { html: string; client: QueryClient } {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const key =
    metric === "pulse"
      ? queryKeys.insightsPulseIntraday(DAY)
      : queryKeys.insightsVitalIntraday(metric, DAY);
  if (data !== undefined) client.setQueryData(key, data);
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en">
        <IntradayPulseChart
          metric={metric}
          userTimezone="UTC"
          initialDateKey={DAY}
        />
      </I18nProvider>
    </QueryClientProvider>,
  );
  return { html, client };
}

const day = (type: string, buckets: number) => ({
  dateKey: DAY,
  bucketMinutes: 10,
  resolution: "tenMin",
  type,
  series: Array.from({ length: buckets }, (_, i) => ({
    startMinute: i * 10,
    mean: 95,
    count: 1,
  })),
});

describe("intraday chart for SpO2 and HRV", () => {
  it("titles the SpO2 day and reads it under its own key", () => {
    const { html, client } = render("spo2", day("OXYGEN_SATURATION", 6));
    expect(html).toContain("SpO₂ through the day");
    expect(html).toContain('data-slot="intraday-spo2-chart"');
    expect(html).not.toContain("Not enough SpO₂ readings");
    expect(
      client
        .getQueryCache()
        .find({ queryKey: queryKeys.insightsVitalIntraday("spo2", DAY) }),
    ).toBeDefined();
  });

  it("titles the HRV day and says so when it has too few readings", () => {
    const { html } = render("hrv", day("HRV_RMSSD", 1));
    expect(html).toContain("HRV through the day");
    expect(html).toContain(
      "Not enough HRV readings for this day to show its shape yet.",
    );
  });

  it("keeps the pulse chart as it was", () => {
    const { html } = render("pulse", day("PULSE", 0));
    expect(html).toContain("Pulse through the day");
    expect(html).toContain('data-slot="intraday-pulse-chart"');
  });
});
