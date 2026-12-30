/**
 * Settings → Coach says what the Coach reads at the saved setting, in one
 * sentence, beside the link into the Coach's own settings: how many of the
 * switches above it are on, out of how many, and how far back it looks.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/use-ai-capability", () => ({
  useAiCapability: () => ({
    available: true,
    reason: null,
    onDeviceAllowed: false,
  }),
  // v1.41 — the thinking depth reads the resolved block; none here.
  useCoachReasoning: () => null,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/settings/coach",
}));

import { I18nProvider } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import {
  DEFAULT_COACH_PREFS,
  type CoachPrefs,
} from "@/lib/validations/coach-prefs";
import { CoachPrefsSection } from "../coach-prefs-section";

function read(prefs: CoachPrefs) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: 0, staleTime: Infinity } },
  });
  client.setQueryData(queryKeys.coachPrefs(), prefs);
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en">
        <CoachPrefsSection isAuthenticated />
      </I18nProvider>
    </QueryClientProvider>,
  );
  const match = html.match(
    /data-slot="coach-prefs-sources-summary"[^>]*>([^<]*)</,
  );
  expect(match, "summary rendered").not.toBeNull();
  const switches = [
    ...html.matchAll(
      /<button[^>]*data-slot="coach-prefs-sees-(?!label|save)[^>]*>/g,
    ),
  ].map((m) => m[0].includes('aria-checked="true"'));
  return { text: match![1], switches };
}

describe("Settings → Coach sources summary", () => {
  it("counts the switches above it and says the whole history is read", () => {
    for (const excludeMetrics of [[], ["sleep", "bp"]] as const) {
      const { text, switches } = read({
        ...DEFAULT_COACH_PREFS,
        excludeMetrics: [...excludeMetrics],
      });
      expect(switches.length).toBeGreaterThan(5);
      expect(text).toBe(
        `The Coach sees ${switches.filter(Boolean).length} of ${switches.length} data areas and your whole history.`,
      );
    }
  });

  it("does not count the saved clusters, which are no limit", () => {
    expect(read({ ...DEFAULT_COACH_PREFS, dataClusters: [] }).text).toBe(
      read(DEFAULT_COACH_PREFS).text,
    );
  });

  it("names a bounded lookback in the picker's words", () => {
    const bounded = (defaultWindow: CoachPrefs["defaultWindow"]) =>
      read({ ...DEFAULT_COACH_PREFS, defaultWindow }).text;
    expect(bounded("last90days")).toMatch(
      /data areas and looks back 90 days\.$/,
    );
    expect(bounded("lastYear")).toMatch(
      /data areas and looks back 12 months\.$/,
    );
  });
});
