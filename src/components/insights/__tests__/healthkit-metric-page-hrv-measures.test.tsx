import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { I18nProvider } from "@/lib/i18n/context";

/**
 * #1110 — since iOS 27 one Apple Watch writes both HRV measures, SDNN
 * (`HEART_RATE_VARIABILITY`) and RMSSD (`HRV_RMSSD`). With both present each
 * gets its own chart, titled with its measure; they are never drawn as one
 * line. #2013 — the HRV rule: RMSSD leads whenever there is any, and the
 * strip, the chart titles and the source link name the measure shown.
 *
 * The chart is `next/dynamic`; the stub echoes the props that matter. The
 * page header's (i) is too, and carries neither, so it draws nothing here.
 */
vi.mock("@/hooks/use-ai-capability", () => ({
  useAiCapability: () => ({
    available: true,
    reason: null,
    onDeviceAllowed: true,
  }),
  useAiProviderState: () => ({ responseTimeoutMs: 60_000 }),
}));
vi.mock("next/dynamic", () => ({
  default: () => {
    const Stub = (props: {
      types?: string[];
      title?: string;
      onVisibleStats?: unknown;
      metric?: string;
    }) =>
      props.types || props.metric ? (
        <div
          data-slot={props.metric ? "intraday-stub" : "chart-stub"}
          data-types={(props.types ?? []).join(",")}
          data-title={props.title ?? ""}
          data-reports-stats={props.onVisibleStats ? "yes" : "no"}
        />
      ) : null;
    Stub.displayName = "HealthChartStub";
    return Stub;
  },
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/insights/hrv" }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { timezone: "UTC", dateOfBirth: null, gender: null },
    isAuthenticated: true,
  }),
}));
vi.mock("@/hooks/use-insights-layout-prefs", () => ({
  useInsightsLayoutPrefs: () => ({ layout: null, compareBaseline: false }),
}));
const analyticsMock = vi.fn();
vi.mock("@/hooks/use-insights-analytics", () => ({
  useInsightsAnalytics: () => analyticsMock(),
}));

import InsightsHrvPage from "@/app/insights/hrv/page";

function render() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <I18nProvider initialLocale="en">
        <InsightsHrvPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

/** The metric charts; the day's intraday chart below them is not one. */
function charts(html: string): Array<{ types: string; title: string }> {
  return [
    ...html.matchAll(
      /data-slot="chart-stub" data-types="([^"]*)" data-title="([^"]*)"/g,
    ),
  ].map((m) => ({ types: m[1]!, title: m[2]! }));
}

beforeEach(() => {
  analyticsMock.mockReset();
});

const both = {
  data: {
    summaries: {
      HEART_RATE_VARIABILITY: { count: 30 },
      HRV_RMSSD: { count: 28 },
    },
    hrvMeasure: "HRV_RMSSD",
  },
  isEmpty: false,
};

function provenanceHref(html: string): string | null {
  const tag = html.match(
    /<a[^>]*data-slot="source-provenance-link"[^>]*>/,
  )?.[0];
  return tag?.match(/href="([^"]*)"/)?.[1] ?? null;
}

describe("/insights/hrv — SDNN and RMSSD kept apart (#1110, #2013)", () => {
  it("leads with RMSSD and charts SDNN on its own when both have readings", () => {
    analyticsMock.mockReturnValue(both);
    const found = charts(render());
    expect(found).toEqual([
      { types: "HRV_RMSSD", title: "Heart rate variability (RMSSD)" },
      {
        types: "HEART_RATE_VARIABILITY",
        title: "Heart rate variability (SDNN)",
      },
    ]);
  });

  it("names the measure the summary describes and links its source ladder", () => {
    // #2013: the page showed an RMSSD chart beside an unnamed SDNN summary and
    // linked the SDNN ladder.
    analyticsMock.mockReturnValue(both);
    const html = render();
    expect(html).toContain("Heart rate variability (RMSSD)</");
    expect(provenanceHref(html)).toBe(
      "/insights/sources?type=HRV_RMSSD&amp;from=%2Finsights%2Fhrv",
    );
  });

  it("lets only the primary chart write the stat strip's window", () => {
    // Two charts writing the one stats slot replaced each other's window on
    // every render: React's update-depth error, and the chart failed to load.
    analyticsMock.mockReturnValue(both);
    const flags = [
      ...render().matchAll(
        /data-slot="chart-stub"[^>]*data-reports-stats="(yes|no)"/g,
      ),
    ].map((m) => m[1]);
    expect(flags).toEqual(["yes", "no"]);
  });

  it("charts SDNN alone, named, and links the SDNN ladder without RMSSD", () => {
    analyticsMock.mockReturnValue({
      data: {
        summaries: { HEART_RATE_VARIABILITY: { count: 30 } },
        hrvMeasure: "HEART_RATE_VARIABILITY",
      },
      isEmpty: false,
    });
    const html = render();
    expect(charts(html)).toEqual([
      {
        types: "HEART_RATE_VARIABILITY",
        title: "Heart rate variability (SDNN)",
      },
    ]);
    expect(provenanceHref(html)).toBe(
      "/insights/sources?type=HEART_RATE_VARIABILITY&amp;from=%2Finsights%2Fhrv",
    );
  });

  it("charts RMSSD alone, named, for a ring or strap user", () => {
    analyticsMock.mockReturnValue({
      data: {
        summaries: { HRV_RMSSD: { count: 28 } },
        hrvMeasure: "HRV_RMSSD",
      },
      isEmpty: false,
    });
    const html = render();
    expect(charts(html)).toEqual([
      { types: "HRV_RMSSD", title: "Heart rate variability (RMSSD)" },
    ]);
    expect(provenanceHref(html)).toBe(
      "/insights/sources?type=HRV_RMSSD&amp;from=%2Finsights%2Fhrv",
    );
  });

  it("leads with the measure the server names, not the one the counts suggest", () => {
    // ios-dev#233: the choice is the server's (`hrvMeasure` on the summaries
    // slice); the page never re-derives it from the summaries.
    analyticsMock.mockReturnValue({
      data: { ...both.data, hrvMeasure: "HEART_RATE_VARIABILITY" },
      isEmpty: false,
    });
    const html = render();
    expect(charts(html)[0]).toEqual({
      types: "HEART_RATE_VARIABILITY",
      title: "Heart rate variability (SDNN)",
    });
    expect(provenanceHref(html)).toBe(
      "/insights/sources?type=HEART_RATE_VARIABILITY&amp;from=%2Finsights%2Fhrv",
    );
  });
});
