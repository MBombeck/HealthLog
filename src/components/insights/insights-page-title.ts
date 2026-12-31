import { useTranslations } from "@/lib/i18n/context";
import {
  INSIGHTS_OVERVIEW_PATH,
  SUB_PAGE_SLUGS,
  type SubPageSlug,
} from "@/lib/insights/sub-page-metric";
import { SUB_PAGE_TABS } from "@/lib/insights/sub-page-tabs";
import { useDocumentTitle } from "@/lib/navigation/route-title";
import { HEALTHLOG_SCORES } from "@/lib/scores/registry";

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
 * The name of a page one level below a named one, so opening it from there is
 * announced: a workout by its kind, everything else by its own heading.
 */
const DETAIL_TITLE_KEYS: Readonly<Record<string, (id: string) => string>> = {
  workouts: () => "palette.records.kind.workout",
  ecg: () => "insights.ecg.recordTitle",
  nutrients: (code) => `nutrients.names.${code}`,
  // An unknown slug shows readiness.
  scores: (slug) =>
    (
      Object.values(HEALTHLOG_SCORES).find((score) => score.slug === slug) ??
      HEALTHLOG_SCORES.READINESS
    ).titleKey,
  values: () => "insights.scorePage.allValues",
};

/**
 * The name of the Insights page at `pathname`, as its pill, catalog entry or
 * heading reads. Null for the overview, where the shell's "Insights" stands.
 */
export function insightsPageTitleKey(pathname: string): string | null {
  const prefix = INSIGHTS_OVERVIEW_PATH + "/";
  if (!pathname.startsWith(prefix)) return null;
  const [slug, id] = pathname.slice(prefix.length).split("/");
  if (id && Object.hasOwn(DETAIL_TITLE_KEYS, slug)) {
    return DETAIL_TITLE_KEYS[slug](id);
  }
  if (SUB_PAGE_SLUG_SET.has(slug)) {
    return SUB_PAGE_TABS[slug as SubPageSlug].labelKey;
  }
  // Opened from a metric, not listed in the search as a page of its own.
  if (slug === "sources") return "sourceProvenance.title";
  if (slug === "relations") return "insights.mood.discovery.subheading";
  return INSIGHTS_EXTRA_PAGES.find((p) => p.slug === slug)?.labelKey ?? null;
}

/** The Insights shell's claim on the document title (`route-title.ts`). */
export function useInsightsPageTitle(pathname: string): void {
  const { t } = useTranslations();
  const key = insightsPageTitleKey(pathname);
  const name = key === null ? null : t(key);
  // An address with an unknown nutrient has no name and shows "not found".
  useDocumentTitle(name === key ? null : name);
}
