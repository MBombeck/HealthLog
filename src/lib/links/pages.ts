/**
 * The pages a link may open without naming a record, part of the link
 * registry (`hrefs.ts` re-exports everything here).
 *
 * A module of its own, with no imports, because the app shell reads page
 * paths (`full-bleed.ts`, the capture picker) and the shell is in the first
 * load of every page. Through `hrefs.ts` it pulled the metric sub-page table
 * and the Coach source map into all of them; `client-route-zod-guard.test.ts`
 * keeps the shell off that table.
 */
export const PAGES = {
  medications: "/medications",
  illness: "/illness",
  labs: "/labs",
  imaging: "/imaging",
  mood: "/mood",
  seizures: "/seizures",
  mentalWellbeing: "/mental-wellbeing",
  vaccinations: "/vaccinations",
  documents: "/documents",
  insights: "/insights",
  cycle: "/cycle",
  profile: "/profile",
  timeline: "/timeline",
  measurements: "/measurements",
} as const;

export type AppPage = keyof typeof PAGES;

/** A page as it is, with nothing open. */
export function pageHref(page: AppPage): string {
  return PAGES[page];
}

/** The workouts page, a domain page the Insights shell hosts. */
export const WORKOUTS_HREF = `${PAGES.insights}/workouts`;

/** The nutrients page, a domain page the Insights shell hosts. */
export const NUTRIENTS_HREF = `${PAGES.insights}/nutrients`;

/**
 * The SMART Health Card page (#1437), opened from the foot of Labs or
 * Vaccinations; `?from=` names the page its back link returns to. Here, in
 * the import-free leaf, so the two pages link it without the registry.
 */
export function healthCardHref(from: "labs" | "vaccinations"): string {
  return `/health-card?from=${from}`;
}
