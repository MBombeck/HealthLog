/**
 * Every in-app link to a metric's page, spelled once: a measurement type, a
 * Coach source or briefing key, a sub-page slug, or a derived score.
 *
 * Split from `./hrefs.ts` so that a page linking only to records does not
 * load the sub-page table and the Coach source map this module reads.
 * `route-literal-guard.test.ts` counts both modules as the registry.
 *
 * Pure and client-safe: no server imports.
 */
import type { CoachScopeSource } from "@/lib/ai/coach/types";
import { COACH_SOURCE_MEASUREMENT_TYPES } from "@/lib/ai/coach/source-measurement-types";
import {
  SUB_PAGE_SLUGS,
  subPageSlugForType,
  type SubPageSlug,
} from "@/lib/insights/sub-page-metric";
import { PAGES } from "@/lib/links/pages";

const id = encodeURIComponent;

/**
 * The one table of metric pages that are not a measurement type's own
 * sub-page. Everything else resolves through `SUB_PAGE_METRIC`
 * (`subPageSlugForType`): a measurement type, a Coach source key through its
 * types, or a sub-page slug as it is. Keys are lower case with dashes.
 */
const METRIC_PAGES: ReadonlyMap<string, string> = new Map([
  // Medication adherence and the GLP-1 plateau read intake events.
  ["compliance", "medications"],
  ["glp1-plateau", "medications"],
  // Derived scores with pages of their own.
  ["health-score", "scores/health"],
  ["readiness", "scores/readiness"],
  ["sleep-score", "scores/sleep"],
  ["stress-score", "scores/stress"],
  ["strain-score", "scores/strain"],
  ["recovery", "recovery"],
]);

const SLUGS: ReadonlySet<string> = new Set(SUB_PAGE_SLUGS);

/** An insights sub-page. */
export function insightsPageHref(slug: SubPageSlug): string {
  return `${PAGES.insights}/${slug}`;
}

/** The list of one measurement type's values, for a type with no page. */
export function measurementValuesHref(type: string): string {
  return `${PAGES.insights}/values/${id(type)}`;
}

/**
 * The page a metric opens, in any spelling the app carries: a measurement
 * type (`VO2_MAX`), a Coach source or briefing key (`vo2_max`, `resting_hr`,
 * `bp`), a sub-page slug (`cardio-fitness`), or one of the keys above. Null
 * when the metric has no page of its own.
 */
export function metricHref(key: string): string | null {
  const raw = key.trim();
  if (raw === "") return null;
  const lower = raw.toLowerCase();
  const dashed = lower.replace(/_/g, "-");
  const page = METRIC_PAGES.get(dashed);
  if (page) return `${PAGES.insights}/${page}`;
  if (SLUGS.has(dashed)) return insightsPageHref(dashed as SubPageSlug);
  const sourceTypes = Object.hasOwn(COACH_SOURCE_MEASUREMENT_TYPES, lower)
    ? COACH_SOURCE_MEASUREMENT_TYPES[lower as CoachScopeSource]
    : [];
  const type = sourceTypes[0] ?? raw.toUpperCase();
  const slug = subPageSlugForType(type);
  return slug ? insightsPageHref(slug) : null;
}

/** A measurement type's page, or its value list when it has none. */
export function measurementTypeHref(type: string): string {
  return metricHref(type) ?? measurementValuesHref(type);
}
