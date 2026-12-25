/**
 * Every nutrient the overview can show leads to its own page. The page is
 * where a day's source and the person's own target sit, so a card without the
 * way there leaves both to whoever types the address.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "@/lib/i18n/context";
import type { MessageBundle } from "@/lib/i18n/load-locale";
import { nutrientHref } from "@/lib/links/hrefs";
import {
  NUTRIENT_CATALOG,
  nutrientCodesInGroup,
  type NutrientCode,
} from "@/lib/nutrients/catalog";
import { queryKeys } from "@/lib/query-keys";

import InsightsNutrientsPage from "@/app/insights/nutrients/page";
import en from "../../../../../messages/en.json";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("range=30"),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/insights/nutrients",
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { id: "u1", timezone: "UTC", modules: { nutrients: true } },
    isAuthenticated: true,
  }),
}));

const RANGE = 30;
const CODES = Object.keys(NUTRIENT_CATALOG) as NutrientCode[];

/** The overview as it renders with exactly `codes` logged in the range. */
function overview(codes: readonly NutrientCode[]): string {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(queryKeys.nutrientIntake(RANGE), {
    days: RANGE,
    firstDay: "2026-01-01",
    lastAttempt: null,
    nutrients: codes.map((nutrient) => ({
      nutrient,
      unit: NUTRIENT_CATALOG[nutrient].unit,
      summary: {
        mean: 10,
        loggedDays: 20,
        coverageDays: 25,
        percent: null,
        percentOf: null,
        daysAboveLimit: null,
        daysAboveUpperLimit: null,
        daysWithIntake: 20,
      },
      effectiveTarget: null,
    })),
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <I18nProvider
        initialLocale="en"
        initialMessages={en as unknown as MessageBundle}
      >
        <InsightsNutrientsPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe("the way from the overview to a nutrient's page", () => {
  it("is there for every code of the catalog", () => {
    expect(CODES.length).toBeGreaterThan(30);
    // The macro card shows one code at a time and its link follows the
    // choice, so each macro stands alone; everything else is on one page.
    const macros = nutrientCodesInGroup("energy_macro");
    const rest = overview(CODES.filter((code) => !macros.includes(code)));
    const missing = CODES.filter((code) => {
      const html = macros.includes(code) ? overview([code]) : rest;
      return !html.includes(`href="${nutrientHref(code, RANGE)}"`);
    });
    expect(missing).toEqual([]);
  });
});
