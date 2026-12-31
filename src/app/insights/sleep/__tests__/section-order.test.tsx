import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "@/lib/i18n/context";

function stub(name: string) {
  return function Stub() {
    return <div data-stub={name} />;
  };
}

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u" } }) }));
vi.mock("@/hooks/use-module-enabled", () => ({ useModuleEnabled: () => true }));
vi.mock("@/hooks/use-insights-analytics", () => ({
  useInsightsAnalytics: () => ({ isEmpty: false }),
}));
vi.mock("@/components/insights/sleep/use-sleep-rhythm", () => ({
  useSleepRhythm: () => ({ isError: false, error: null, refetch: vi.fn() }),
}));
vi.mock("@/components/insights/sub-page-shell", () => ({
  SubPageShell: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/insights/sleep/sleep-night-card", () => ({
  SleepNightCard: stub("night"),
}));
vi.mock("@/components/insights/sleep-overview", () => ({
  SleepOverview: stub("overview"),
}));
vi.mock("@/components/insights/metric-status-card", () => ({
  MetricStatusCard: stub("status"),
}));
vi.mock("@/components/insights/sleep/sleep-rhythm-section", () => ({
  SleepRhythmSection: stub("rhythm"),
}));
vi.mock("@/components/insights/sleep/average-sleep-section", () => ({
  AverageSleepSection: stub("average"),
}));
vi.mock("@/components/insights/sleep/chronotype-section", () => ({
  ChronotypeSection: stub("chronotype"),
}));
vi.mock("@/components/insights/sleep/sleep-quality-section", () => ({
  SleepQualitySection: stub("quality"),
}));
vi.mock("@/components/insights/metric-target-summary", () => ({
  MetricTargetSummary: stub("target"),
}));
vi.mock("@/components/insights/sleep/sleep-apnea-section", () => ({
  SleepApneaSection: stub("apnea"),
}));
vi.mock("@/components/insights/metric-relations-card", () => ({
  MetricRelationsCard: stub("relations"),
}));
vi.mock("@/components/provenance/source-provenance-link", () => ({
  SourceProvenanceLink: stub("sources"),
}));

import SleepPage from "../page";

describe("the sleep page", () => {
  it("shows the sleep target with the sleep, not under the apnea device's figures", () => {
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <SleepPage />
      </I18nProvider>,
    );
    const order = [...html.matchAll(/data-stub="([a-z]+)"/g)].map((m) => m[1]);
    expect(order.slice(-3)).toEqual(["target", "apnea", "sources"]);
    expect(order.indexOf("relations")).toBe(order.indexOf("status") - 1);
  });
});
