import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { I18nProvider } from "@/lib/i18n/context";
import { primeMessages } from "@/lib/i18n/load-locale";
import deMessages from "../../../../messages/de.json";

primeMessages("de", deMessages);

/**
 * A metric page with no data is one empty state with one next step: capture
 * the metric by hand where that works, otherwise connect the source that
 * brings it. Never a state without an action, and no Coach button under it.
 */
vi.mock("@/hooks/use-ai-capability", () => ({
  useAiCapability: () => ({ available: true, reason: null }),
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/insights/visceral-fat",
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { timezone: "UTC", dateOfBirth: null, gender: null },
    isAuthenticated: true,
  }),
}));
vi.mock("@/hooks/use-insights-layout-prefs", () => ({
  useInsightsLayoutPrefs: () => ({ layout: null, compareBaseline: false }),
}));
vi.mock("@/hooks/use-insights-analytics", () => ({
  useInsightsAnalytics: () => ({ data: { summaries: {} }, isEmpty: true }),
}));

import InsightsViszeralfettPage from "@/app/insights/visceral-fat/page";
import InsightsStepsPage from "@/app/insights/steps/page";

function render(node: React.ReactNode, locale: "en" | "de") {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider initialLocale={locale}>{node}</I18nProvider>
    </QueryClientProvider>,
  );
}

describe("the empty metric page's next step", () => {
  it("offers connecting a source when the metric is not captured by hand", () => {
    for (const page of [
      <InsightsViszeralfettPage key="v" />,
      <InsightsStepsPage key="s" />,
    ]) {
      const html = render(page, "de");
      expect(html).toContain('href="/settings/integrations"');
      expect(html).toContain(deMessages.metricCatalog.connectCta);
      expect(html).not.toContain('data-slot="coach-launch-');
    }
  });
});
