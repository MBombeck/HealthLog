/**
 * Every in-app link to a record kind or a metric page, spelled once.
 *
 * Surfaces that point at a record (the day view, the timeline lanes, search
 * hits, what changed since the last visit) or at a metric's page (the
 * briefing, the dashboard tiles, milestones, the `/insights?metric=` deep
 * links, a value's name in the day and on the timeline) take the address
 * from here. Each used to spell it by hand, and the spellings drifted: a dose
 * opened a redirect page, a lab day opened the bare list, VO₂ max had two
 * pages. `route-literal-guard.test.ts` keeps route literals for these pages
 * out of the producers and ratchets them everywhere else.
 *
 * What a link may carry is what its page reads:
 *  - `?day=YYYY-MM-DD` on any page opens the day layer over it (the shell
 *    mounts it for every page, `src/components/day/day-layer.tsx`), so a
 *    day link names the page the day is about and the day itself;
 *  - `?tab=` on a medication (`medication-detail-tabs.tsx`), `?analyte=` on
 *    the lab list (`src/app/labs/page.tsx`), `?from&to` on the mood list
 *    (`mood-list-filters.ts`);
 *  - one record by id: `?dose=` (vaccinations), `?doc=` (documents),
 *    `?event=` (seizures), `?symptom=` (illness), `?assessment=`
 *    (mental wellbeing), `?exam=` (imaging), each read through
 *    `useDeepLinkedRecord`.
 *
 * Visits and treatment series live on the care page, whose two spellings
 * (wire and web) are owned by `src/lib/encounters/visit-links.ts`; the record
 * table names its builders, and `webHref` turns a wire path into the one the
 * browser opens without the redirect.
 *
 * Links to a metric's page live in `./metric-hrefs.ts`: they read the
 * sub-page table and the Coach source map, which a page that only links to a
 * record should not carry on its first load.
 *
 * Pure and client-safe: no server imports.
 */
import { DAY_QUERY_PARAM, type DateKey } from "@/lib/day/contract";
import {
  CARE_WEB_PATH,
  CARE_WIRE_PATH,
  treatmentSeriesPath,
  visitPath,
} from "@/lib/encounters/visit-links";
import { PAGES, type AppPage } from "@/lib/links/pages";

/* ─── Pages ──────────────────────────────────────────────────────────────── */

export {
  NUTRIENTS_HREF,
  pageHref,
  WORKOUTS_HREF,
  type AppPage,
} from "@/lib/links/pages";

/** The cycle page on its settings tab (`?tab=` is read by the cycle page). */
export const CYCLE_SETTINGS_HREF = `${PAGES.cycle}?tab=settings`;

/**
 * Every notification kind against every delivery channel, the last group of
 * Settings > Notifications. `/notifications` forwards here (next.config.ts).
 */
export const NOTIFICATIONS_PER_CHANNEL_HREF =
  "/settings/notifications#per-channel";

/** The ECG recordings' own page. */
export const ECG_HREF = `${PAGES.insights}/ecg`;

/**
 * A connection's own card on the integrations page, by its key (`oura`,
 * `apple-health`). The anchors on the page are held to it by
 * `sync-stall-deeplink-guard.test.ts`.
 */
export function integrationHref(key: string): string {
  return `/settings/integrations#${key}`;
}

/** The vault filtered to lab reports (`?kind=` is read by the documents page). */
export const LAB_DOCUMENTS_HREF = `${PAGES.documents}?kind=LAB_RESULT`;

/** A page with the day layer open on `day` over it. */
export function dayHref(page: AppPage, day: DateKey): string {
  return `${PAGES[page]}?${DAY_QUERY_PARAM}=${day}`;
}

/* ─── Records ────────────────────────────────────────────────────────────── */

const id = encodeURIComponent;

/** One record, by its kind and id (an analyte by its name). */
const RECORDS = {
  medication: (v: string) => `${PAGES.medications}/${id(v)}`,
  /** The medication's dose history, where intakes and dose changes live. */
  medicationHistory: (v: string) => `${PAGES.medications}/${id(v)}?tab=history`,
  /** The values before and since the medication began. */
  medicationEffect: (v: string) => `${PAGES.medications}/${id(v)}?tab=effect`,
  illness: (v: string) => `${PAGES.illness}/${id(v)}`,
  symptom: (v: string) => `${PAGES.illness}?symptom=${id(v)}`,
  biomarker: (v: string) => `${PAGES.labs}/${id(v)}`,
  analyte: (v: string) => `${PAGES.labs}?analyte=${id(v)}`,
  vaccination: (v: string) => `${PAGES.vaccinations}?dose=${id(v)}`,
  imagingExam: (v: string) => `${PAGES.imaging}?exam=${id(v)}`,
  document: (v: string) => `${PAGES.documents}?doc=${id(v)}`,
  seizure: (v: string) => `${PAGES.seizures}?event=${id(v)}`,
  assessment: (v: string) => `${PAGES.mentalWellbeing}?assessment=${id(v)}`,
  workout: (v: string) => `${PAGES.insights}/workouts/${id(v)}`,
  meal: (v: string) => `${PAGES.insights}/nutrients?meal=${id(v)}`,
  /** On the wire: the care page keeps `/checkups` there for older iOS. */
  visit: visitPath,
  treatmentSeries: treatmentSeriesPath,
} as const satisfies Record<string, (value: string) => string>;

export type RecordHrefKind = keyof typeof RECORDS;

export const RECORD_HREF_KINDS = Object.keys(RECORDS) as RecordHrefKind[];

export function recordHref(kind: RecordHrefKind, value: string): string {
  return RECORDS[kind](value);
}

/** A lab reading: its marker's page, else the list filtered to its name. */
export function labHref(reading: {
  biomarkerId: string | null;
  analyte?: string | null;
}): string {
  if (reading.biomarkerId) return recordHref("biomarker", reading.biomarkerId);
  if (reading.analyte) return recordHref("analyte", reading.analyte);
  return PAGES.labs;
}

/**
 * A day of lab readings: the marker when every reading of the day is one
 * marker, otherwise the day itself over the lab list.
 */
export function labDayHref(
  day: DateKey,
  biomarkerIds: readonly (string | null)[],
): string {
  const ids = new Set(biomarkerIds);
  const [only] = ids;
  return ids.size === 1 && only
    ? recordHref("biomarker", only)
    : dayHref("labs", day);
}

/** The nutrients page on a range (7, 30, 90, or 0 for All). */
export function nutrientsHref(range: number): string {
  return `${PAGES.insights}/nutrients?range=${range}`;
}

/** Every discovered relation, with the page to lead back to. */
export function relationsHref(from: string | null): string {
  const path = `${PAGES.insights}/relations`;
  return from ? `${path}?from=${encodeURIComponent(from)}` : path;
}

/** One nutrient's page on a range, the overview's range carried over. */
export function nutrientHref(code: string, range: number): string {
  return `${PAGES.insights}/nutrients/${encodeURIComponent(code)}?range=${range}`;
}

/** The mood list filtered to one day, where the day's entries and notes sit. */
export function moodDayHref(day: DateKey): string {
  return `${PAGES.mood}?from=${day}&to=${day}`;
}

/**
 * A server-built link as the browser opens it: a care-page path on the wire
 * (`/checkups…`, kept there for older iOS builds) becomes its web spelling,
 * so a click lands on the page instead of on the redirect. Anything else is
 * returned as it is.
 */
export function webHref(href: string): string {
  if (
    href === CARE_WIRE_PATH ||
    href.startsWith(`${CARE_WIRE_PATH}?`) ||
    href.startsWith(`${CARE_WIRE_PATH}#`)
  ) {
    return `${CARE_WEB_PATH}${href.slice(CARE_WIRE_PATH.length)}`;
  }
  return href;
}
