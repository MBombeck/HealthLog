import { useTranslations } from "@/lib/i18n/context";
import {
  INSIGHTS_OVERVIEW_PATH,
  SUB_PAGE_SLUGS,
  type SubPageSlug,
} from "@/lib/insights/sub-page-metric";
import { SUB_PAGE_TABS } from "@/lib/insights/sub-page-tabs";
import { useDocumentTitle } from "@/lib/navigation/route-title";

/**
 * Insights pages that are not a metric of the tab strip but still a page of
 * their own, reached from the strip's catalog and the overview.
 */
export const INSIGHTS_EXTRA_PAGES: ReadonlyArray<{
  slug: string;
  labelKey: string;
  surface?: string;
}> = [
  { slug: "catalog", labelKey: "insights.navCatalog" },
  {
    slug: "recovery",
    labelKey: "insights.navRecovery",
    surface: "insights-page:recovery",
  },
  { slug: "ecg", labelKey: "insights.navEcg" },
];

const SUB_PAGE_SLUG_SET: ReadonlySet<string> = new Set(SUB_PAGE_SLUGS);

/**
 * The name of the Insights page at `pathname`, as its pill or catalog entry
 * reads. One workout is named by its kind, so opening it from the list is
 * announced; an ECG recording and a nutrient keep their list's name.
 * Null for the overview and for a page that is neither (the shell's
 * "Insights" stands).
 */
export function insightsPageTitleKey(pathname: string): string | null {
  const prefix = INSIGHTS_OVERVIEW_PATH + "/";
  if (!pathname.startsWith(prefix)) return null;
  const [slug, id] = pathname.slice(prefix.length).split("/");
  if (slug === "workouts" && id) return "palette.records.kind.workout";
  if (SUB_PAGE_SLUG_SET.has(slug)) {
    return SUB_PAGE_TABS[slug as SubPageSlug].labelKey;
  }
  return INSIGHTS_EXTRA_PAGES.find((p) => p.slug === slug)?.labelKey ?? null;
}

/** The Insights shell's claim on the document title (`route-title.ts`). */
export function useInsightsPageTitle(pathname: string): void {
  const { t } = useTranslations();
  const key = insightsPageTitleKey(pathname);
  useDocumentTitle(key === null ? null : t(key));
}
