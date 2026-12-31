/**
 * Centralized TanStack Query key factory.
 *
 * Every useQuery/invalidateQueries call should go through this factory so that
 * mutations invalidate the right consumers. Hard-coded string arrays drifted in
 * the past (e.g. ["measurements"] didn't invalidate ["analytics"] on the
 * dashboard), so treat this module as the single source of truth.
 *
 * The factory is split into per-feature files under this directory; this
 * index assembles them into the one `queryKeys` object every call site
 * imports (`@/lib/query-keys` resolves here). The dependent-key bundles
 * live here too because they fan out across feature boundaries.
 */

import type { QueryClient, QueryKey } from "@tanstack/react-query";

import { adminKeys } from "./admin";
import { aiRunKeys } from "./ai-runs";
import { allergyKeys } from "./allergies";
import { authKeys } from "./auth";
import { coachKeys } from "./coach";
import { familyHistoryKeys } from "./family-history";
import { customMetrics } from "./custom-metrics";
import { chartContextKeys } from "./chart-context";
import { cycleKeys } from "./cycle";
import { dailyKeys } from "./daily";
import { dashboardKeys } from "./dashboard";
import { dayKeys } from "./day";
import { environmentKeys } from "./environment";
import { documentKeys } from "./documents";
import { encounterKeys } from "./encounters";
import { illnessKeys } from "./illness";
import { insightsKeys } from "./insights";
import { integrationKeys } from "./integrations";
import { labKeys } from "./labs";
import { measurementKeys } from "./measurements";
import { measurementReminderKeys } from "./measurement-reminders";
import { medicationKeys } from "./medications";
import { mentalHealthKeys } from "./mental-health";
import { moodKeys } from "./mood";
import { nutrientKeys } from "./nutrients";
import { onboardingKeys } from "./onboarding";
import { recordSettingsKeys } from "./record-settings";
import { profileKeys } from "./profile";
import { settingsKeys } from "./settings";
import { timelineKeys } from "./timeline";
import { searchKeys } from "./search";
import { sharingKeys } from "./sharing";
import { vaccinationKeys } from "./vaccinations";
import { seizureKeys } from "./seizures";
import { imagingKeys } from "./imaging";
import { workoutKeys } from "./workouts";
import { activityKeys } from "./activity";
import { provenanceKeys } from "./provenance";

export const queryKeys = {
  ...authKeys,
  ...measurementKeys,
  ...moodKeys,
  ...dailyKeys,
  ...dashboardKeys,
  ...insightsKeys,
  ...medicationKeys,
  ...coachKeys,
  ...adminKeys,
  ...integrationKeys,
  ...workoutKeys,
  ...activityKeys,
  ...provenanceKeys,
  ...settingsKeys,
  ...cycleKeys,
  ...chartContextKeys,
  ...measurementReminderKeys,
  ...labKeys,
  ...illnessKeys,
  ...mentalHealthKeys,
  ...allergyKeys,
  ...familyHistoryKeys,
  ...environmentKeys,
  ...documentKeys,
  ...encounterKeys,
  ...customMetrics,
  ...nutrientKeys,
  ...onboardingKeys,
  ...recordSettingsKeys,
  ...profileKeys,
  ...sharingKeys,
  ...vaccinationKeys,
  ...seizureKeys,
  ...imagingKeys,
  ...aiRunKeys,
  ...dayKeys,
  ...timelineKeys,
  ...searchKeys,
};

export { recordSettingsKeys } from "./record-settings";

/**
 * v1.36.0 — every read a grant transition can make stale.
 *
 * Inviting, accepting, revoking and renouncing all change the same three
 * answers: the grant list, the owner's record-activity feed, and
 * `accountAccess` on the account payload — which is what drives the switcher
 * and the banner. A revoke that refreshed the panel but not the payload would
 * leave a switcher entry pointing at a record the server had just closed: the
 * affordance still on screen, the click already refused.
 *
 * v1.37.0 — the managed-profile family joins the bundle as a prefix. A
 * Guardian invitation is accepted through the ordinary
 * `POST /api/account/grants/{id}/accept`, and that acceptance moves a row on a
 * roster the accept route knows nothing about: the invitee stops being PENDING
 * and starts counting toward the last-Guardian floor. Listing the prefix here
 * keeps the roster in step with the act that changed it, rather than asking
 * every future grant transition to remember one more read.
 */
export const grantDependentKeys = [
  queryKeys.accountGrants(),
  queryKeys.accountActivity(),
  queryKeys.authMe(),
  queryKeys.managedProfiles(),
];

/**
 * The start page's reads: the dashboard snapshot, the Today digest and the
 * morning cell behind the score rings. Every write one of them shows evicts
 * all three, so the rings and the asks never disagree about the same dose.
 */
export const dailyReadKeys = [
  queryKeys.dashboardSnapshot(),
  queryKeys.dailyDigest(),
  queryKeys.dailyMorning(),
];

/**
 * Keys that should be invalidated when a measurement is created, updated or
 * deleted. Kept here so dashboards, insights, and targets always stay in sync.
 *
 * v1.4.40 — `["chart-data"]` prefix now lives in the bundle so a
 * fresh measurement evicts every per-chart daily-aggregate cache. The
 * prefix matches every key returned from `queryKeys.chartData(…)` via
 * TanStack's hierarchical-prefix semantics — adding a measurement now
 * refreshes the tile strip *and* the chart row in lockstep instead of
 * leaving the chart row 60 s stale.
 *
 * v1.18.9 — `dashboardSnapshot` joins the bundle, mirroring the
 * v1.16.11 medication fix. The dashboard hero band, score ring, and
 * tile strip all read ONE snapshot query configured with
 * refetchOnMount/WindowFocus off and a 120 s poll; without the key here
 * a blood-pressure (or any) reading added in-app stayed invisible on the
 * Startseite until the poll ticked or a hard reload — the reported #38
 * stale-read. The manual create / update / delete routes already
 * delete the server snapshot cell (`invalidateUserMeasurements`), so the
 * refetch this invalidation triggers returns post-write data at once.
 */
export const measurementDependentKeys = [
  queryKeys.measurements(),
  queryKeys.analytics(),
  queryKeys.insightsRoot(),
  queryKeys.insightsTargets(),
  queryKeys.gamificationAchievements(),
  ...dailyReadKeys,
  ["chart-data"] as const,
  // v1.11.4 — refresh the Trends-row deterministic caption series
  // when a reading changes, in lockstep with the chart row above it.
  ["trend-series"] as const,
  // v1.11.5 — refresh the last-night hypnogram when sleep rows change.
  ["sleep-night"] as const,
  // v1.17.0 — refresh the sleep-debt + chronotype read when sleep rows change.
  ["sleep-rhythm"] as const,
  // v1.42 — an open day and the timeline read every record table, so a
  // write to this one evicts both roots.
  queryKeys.dayRoot(),
  queryKeys.timelineRoot(),
  // A reading answers the check-up that asks for it, and the navigation
  // counts the check-ups still due.
  queryKeys.measurementReminders(),
  queryKeys.navCounts(),
];

/**
 * Keys that should be invalidated when a mood entry is created, updated or
 * deleted.
 *
 * v1.28.42 — `dashboardSnapshot` joins the bundle, mirroring the
 * measurement (v1.18.9) and medication (v1.16.11) fixes for the same #38
 * stale-read class. The dashboard snapshot embeds a mood block and feeds the
 * score ring, but `moodDependentKeys` omitted the key, so a mood logged from
 * the Startseite quick-entry sheet (or on `/mood`) left the dashboard tile /
 * score showing the pre-write value for up to ~120 s (the snapshot query runs
 * refetchOnMount/WindowFocus off with a 120 s poll). The server snapshot bucket
 * is already hard-evicted on a mood write (`invalidateUserMood` sweeps
 * `${userId}|`), so the refetch this invalidation triggers returns post-write
 * data at once.
 */
export const moodDependentKeys = [
  queryKeys.moodEntries(),
  queryKeys.moodAnalytics(),
  queryKeys.moodInsights(),
  queryKeys.insightsRoot(),
  queryKeys.insightsTargets(),
  queryKeys.gamificationAchievements(),
  ...dailyReadKeys,
  // v1.42 — an open day and the timeline read every record table, so a
  // write to this one evicts both roots.
  queryKeys.dayRoot(),
  queryKeys.timelineRoot(),
];

/**
 * Keys invalidated when medications change (CRUD or intake).
 *
 * v1.4.40 — the dashboard's aggregate compliance chart now
 * rides the factory under `dashboardMedicationCompliance`. The prefix
 * `["dashboard-medication-compliance"]` lands in the bundle so an
 * intake POST refreshes the chart immediately rather than waiting for
 * `staleTime`.
 *
 * v1.5.5 D-3 §10 invariant 20 (was C-E2-1 / H-cluster-G) — the
 * per-medication inline compliance chart used to mount under
 * `queryKeys.medicationComplianceChart(medicationId)` which expands to
 * `["compliance-chart-inline", id]`. The prefix `["compliance-chart-inline"]`
 * lands in the bundle so every detail-page mutation (today's-dose,
 * Pausieren, end, purge, edit) evicts the inline compliance tile in
 * one tick. The TanStack hierarchical-prefix semantics catch every
 * per-medication slot under that prefix.
 *
 * `queryKeys.medicationDetail(id)` rides under the
 * `["medications"]` prefix already so a single medication invalidation
 * also evicts its detail-page read.
 *
 * v1.16.11 — `dashboardSnapshot` joins the bundle. The hero band, dose
 * tally, verdict and checklist all read ONE snapshot query configured
 * with refetchOnMount/WindowFocus off and a 120 s poll; without the key
 * here a dose taken from the dashboard stayed visibly due for up to two
 * minutes. The intake routes already hard-evict the server-side
 * snapshot bucket, so the refetch this triggers returns post-write data
 * immediately.
 *
 * v1.29.1 — `dailyDigest` joins the bundle. The Today hero's digest reads
 * `medsToday` from the same server snapshot the intake routes hard-evict,
 * but nothing invalidated the client query, so the digest's "dose due"
 * rail item lingered until a hard reload. Like the snapshot, the digest
 * query runs with refetchOnMount/WindowFocus tuned off, so the intake
 * seam ALSO forces an inactive refetch (it is unmounted while the user is
 * on the medication card); this bundle membership covers the case where
 * the dashboard is the active surface.
 */
export const medicationDependentKeys = [
  queryKeys.medications(),
  queryKeys.navCounts(),
  queryKeys.analytics(),
  queryKeys.insightsRoot(),
  queryKeys.insightsTargets(),
  queryKeys.gamificationAchievements(),
  ...dailyReadKeys,
  ["dashboard-medication-compliance"] as const,
  ["compliance-chart-inline"] as const,
  // v1.42 — an open day and the timeline read every record table, so a
  // write to this one evicts both roots.
  queryKeys.dayRoot(),
  queryKeys.timelineRoot(),
  // v1.43 — a taken supplement dose adds to the day's micronutrients
  // (`source = SUPPLEMENT`), so a dose write evicts the nutrient reads.
  queryKeys.nutrientsRoot(),
];

/**
 * Keys invalidated when cycle data changes (a day-log capture, a period
 * boundary, a day-log delete). The `["cycle"]` prefix catches the calendar
 * windows, the history stats, and the profile read in one tick so the
 * calendar/wheel and predictions panel never read stale rows after a quick
 * log. `insightsRoot()` rides along because phase-correlation cards depend
 * on the same rows.
 */
export const cycleDependentKeys = [
  ...dailyReadKeys,
  queryKeys.cycle(),
  queryKeys.insightsRoot(),
  // v1.42 — an open day and the timeline read every record table, so a
  // write to this one evicts both roots.
  queryKeys.dayRoot(),
  queryKeys.timelineRoot(),
];

/**
 * Keys invalidated by a write to one day of the cycle record: a day-log
 * capture, edit or delete, and a period start or end. It is
 * `cycleDependentKeys` without the reads such a write cannot change: the
 * profile (goal, typical lengths, pregnancy state; only the prefs route writes
 * them), the prefs read, and the custom-symptom list (its own create and
 * delete routes write it). Evicting those as well refetched them after every
 * save, and each answer repainted the page once more while the sheet closed.
 * Everything a day write does change is here: every calendar window (the
 * grid, the ring's verdict, the forecast), the history stats, the insights,
 * the per-date day logs, the calendar feed's status, and the roots outside
 * the vertical.
 */
export const cycleDayWriteKeys = [
  ...dailyReadKeys,
  queryKeys.cycleCalendarRoot(),
  queryKeys.cycleHistoryRoot(),
  queryKeys.cycleInsightsRoot(),
  queryKeys.cycleDayLogRoot(),
  queryKeys.cycleFeedSubscription(),
  queryKeys.insightsRoot(),
  queryKeys.dayRoot(),
  queryKeys.timelineRoot(),
];

/**
 * Keys invalidated when an illness episode starts, ends, is edited, deleted,
 * restored, or a day-log lands. Rest Mode derives from the active-episode set
 * and both daily reads annotate from it (the hero band's "unwell since" frame,
 * the digest's paused nudges), so an episode write must reach the snapshot and
 * digest keys, not only the `["illness"]` tree. Pair every call site with
 * `refetchInactiveDailyReads` — the daily reads are typically unmounted while
 * the user is on the illness surface, and a bare invalidation would mark them
 * stale without refetching (the recurring v1.16.11/v1.29.1/v1.32.19 class).
 */
export const illnessDependentKeys = [
  queryKeys.illness(),
  ...dailyReadKeys,
  // v1.39.2 — a condition's body site is half of the body-site view and of
  // the suggestions a body-site field offers.
  queryKeys.bodySitesAll(),
  // v1.42 — an open day and the timeline read every record table, so a
  // write to this one evicts both roots.
  queryKeys.dayRoot(),
  queryKeys.timelineRoot(),
];

/**
 * Keys invalidated when a visit or an address-book entry changes.
 *
 * Both roots ride together in one bundle rather than two, because the two
 * writes reach each other: renaming a practice changes the label every visit
 * that names it renders, and deleting one nulls the reference on visits that
 * stay. A bundle that evicted only the surface being written would leave the
 * other showing the pre-write name.
 *
 * `useEncounterMutations` and `usePractitionerMutations` are its consumers.
 * It briefly had none — the roots landed a release before the surfaces that
 * read them — and was removed on trunk for that reason; it is back here
 * together with the writes that need it.
 */
export const encounterDependentKeys = [
  ...dailyReadKeys,
  queryKeys.encounters(),
  queryKeys.practitioners(),
  // A visit's form links and unlinks documents, and the document's sheet
  // seeds its replace-set visit picker from its own cached links: left
  // stale, the next tap there would delete the link just made.
  queryKeys.documents(),
  // v1.42 — an open day and the timeline read every record table, so a
  // write to this one evicts both roots.
  queryKeys.dayRoot(),
  queryKeys.timelineRoot(),
];

/**
 * Keys invalidated when a dose is logged, edited, deleted, restored, linked or
 * a booster is minted.
 *
 * The immunization root and the preventive-care root ride together, and that
 * pairing is the whole reason the bundle exists rather than a bare
 * `queryKeys.vaccinations()` eviction: logging a dose runs the satisfy matcher,
 * which re-anchors any booster reminder the dose answers. The checkups list
 * reads that reminder from `["measurement-reminders"]`, so evicting only the
 * dose list would leave a booster on screen the server had already moved a
 * decade out. Both surfaces change on one write; both roots evict on one call.
 *
 * `useVaccinations`' mutations and the booster mint are its consumers.
 */
export const vaccinationDependentKeys = [
  queryKeys.vaccinations(),
  queryKeys.measurementReminders(),
  queryKeys.navCounts(),
  // A dose's form links and unlinks documents, and the document's sheet
  // seeds its replace-set dose picker from its own cached links: left stale,
  // the next tap there would delete the link just made.
  queryKeys.documents(),
  // v1.42 — an open day and the timeline read every record table, so a
  // write to this one evicts both roots.
  queryKeys.dayRoot(),
  queryKeys.timelineRoot(),
];

/**
 * Keys invalidated when a workout is logged, edited or deleted. The Today
 * digest names a workout that just arrived and the write evicts the server's
 * daily caches, so the daily reads ride along; pair call sites with
 * `refetchInactiveDailyReads`, because both are unmounted wherever the form
 * opens outside the dashboard. The Insights tab strip shows the Workouts
 * pill from the presence read.
 */
export const workoutDependentKeys = [
  queryKeys.workouts(),
  queryKeys.insightsPresence(),
  ...dailyReadKeys,
  queryKeys.dayRoot(),
  queryKeys.timelineRoot(),
];

/**
 * Keys invalidated when a lab reading is created, edited, deleted or restored,
 * or a marker is renamed, hidden, merged or deleted. The marker list carries
 * each marker's latest reading, and the "what changed since your last panel"
 * card compares the two newest panels.
 */
export const labDependentKeys = [
  queryKeys.labResults(),
  queryKeys.biomarkers(),
  queryKeys.insightsLabsChanges(),
  queryKeys.dayRoot(),
  queryKeys.timelineRoot(),
  // A lab value answers the check-up that asks for it, which the start page
  // and the navigation count.
  queryKeys.measurementReminders(),
  queryKeys.navCounts(),
  ...dailyReadKeys,
];

/**
 * Keys invalidated when one of the person's own metrics, or an entry of one,
 * is created, edited, deleted or restored. Besides the metric's own reads
 * they stand on their day, on the timeline and in the discovered relations,
 * which name a metric only while it is opted in.
 */
export const customMetricDependentKeys = [
  queryKeys.customMetrics(),
  queryKeys.customMetricEntriesRoot(),
  queryKeys.dayRoot(),
  queryKeys.timelineRoot(),
  queryKeys.insightsCorrelations(),
  queryKeys.insightsPresence(),
];

/** Keys invalidated when an allergy is created, edited or deleted. */
export const allergyDependentKeys = [
  queryKeys.allergies(),
  queryKeys.dayRoot(),
  queryKeys.timelineRoot(),
];

/**
 * Keys invalidated when a document is uploaded, imported, edited, deleted or
 * restored. A document's date places it on its day and on the timeline.
 */
export const documentDependentKeys = [
  queryKeys.documents(),
  queryKeys.dayRoot(),
  queryKeys.timelineRoot(),
  // A visit, a dose, an exam and a lab value list the documents they carry.
  queryKeys.encounters(),
  queryKeys.vaccinations(),
  queryKeys.imaging(),
  queryKeys.labResults(),
];

/**
 * Keys invalidated when an input of the `ai` block on `GET /api/auth/me`
 * changes: the account's own provider (key, local model, compatible endpoint,
 * Codex sign-in), the fallback chain, the central-Codex opt-in, a consent
 * receipt granted or withdrawn, a module switch, Hide Coach, and, for the
 * admin's own session, the operator's assistant switches, server key, central
 * Codex and module availability.
 *
 * Every AI surface reads its capability from that block, so a write that
 * changes an input without evicting `authMe()` leaves the surface on the old
 * answer: a freshly configured provider stays "not set up" until a reload, a
 * removed one keeps offering AI work the server then refuses. The provider and
 * insights roots ride along because they render the same state in detail.
 *
 * `ai-input-invalidation-guard.test.ts` holds every client write to one of
 * those endpoints to this bundle.
 */
export const aiInputDependentKeys = [
  queryKeys.authMe(),
  queryKeys.userAiProvider(),
  queryKeys.insightsRoot(),
];

/**
 * Invalidate every key in the bundle in parallel. Use this from mutation
 * `onSuccess` handlers so the call site stays a one-liner instead of repeating
 * `Promise.all(keys.map(...))` everywhere. A key listed twice (two bundles
 * spread into one list share the day and timeline roots) is invalidated once.
 *
 * Uses `allSettled` so one transient network failure doesn't abort subsequent
 * invalidations (cache would otherwise be left half-stale) and so the `void
 * invalidateKeys(...)` fire-and-forget pattern in delete handlers never
 * surfaces an unhandled rejection.
 *
 * A query still on its first fetch is invalidated once more after that fetch
 * settles. TanStack restarts an in-flight fetch on invalidation only when the
 * query already holds data; without data it hands back the in-flight promise,
 * and that fetch's success clears the invalidated flag. Its answer can predate
 * the write being announced: an upload settling just as a typed search
 * switches the vault list to a fresh key left the list on a read taken before
 * the row existed, with nothing scheduled to correct it.
 */
export function invalidateKeys(
  queryClient: QueryClient,
  keys: readonly QueryKey[],
): Promise<PromiseSettledResult<unknown>[]> {
  const unique = new Map(keys.map((key) => [JSON.stringify(key), key]));
  return Promise.allSettled(
    [...unique.values()].map((queryKey) =>
      invalidateKey(queryClient, queryKey),
    ),
  );
}

async function invalidateKey(
  queryClient: QueryClient,
  queryKey: QueryKey,
): Promise<void> {
  const firstLoads = queryClient.getQueryCache().findAll({
    queryKey,
    predicate: (query) =>
      query.state.data === undefined && query.state.fetchStatus === "fetching",
  });
  await Promise.all([
    queryClient.invalidateQueries({ queryKey }),
    ...firstLoads.map(async (query) => {
      // Its outcome is not ours to report; only that it has ended.
      await query.promise?.catch(() => undefined);
      await queryClient.invalidateQueries({
        queryKey: query.queryKey,
        exact: true,
      });
    }),
  ]);
}

/**
 * Force the start page's reads (`dailyReadKeys`) to refetch even while
 * unmounted. `invalidateKeys` (and every `*DependentKeys` bundle above) marks
 * a query stale with the default `refetchType: "active"`, which only
 * refetches MOUNTED queries — so a write made from the measurement / mood /
 * medication surface leaves the dashboard hero and the Today digest (both
 * typically unmounted while the user is elsewhere) stale until the next mount,
 * which then paints the pre-write state first.
 *
 * Originates from the v1.16.11 dashboard-snapshot fix and the v1.29.1
 * medication-intake fix (`invalidateMedicationReads` below wraps the pair
 * for medication writes). Call this alongside
 * `invalidateKeys(queryClient, xDependentKeys)` from any write whose server
 * route already hard-evicts the snapshot bucket — the forced refetch then
 * returns post-write data immediately, no server change needed.
 */
export async function refetchInactiveDailyReads(
  queryClient: QueryClient,
): Promise<void> {
  await Promise.all(
    dailyReadKeys.map((queryKey) =>
      queryClient.invalidateQueries({ queryKey, refetchType: "inactive" }),
    ),
  );
}

/**
 * After "delete all cycle data". Every read that shows the cycle or the
 * pregnancy state is evicted: the cycle's own, the insights, an open day, the
 * timeline, the emergency card, and the start page's two reads even while
 * unmounted. The cycle reads nobody is looking at are dropped outright, so
 * the page does not open on a deleted calendar while it refetches.
 */
export async function invalidateCycleDataPurge(
  queryClient: QueryClient,
): Promise<void> {
  queryClient.removeQueries({ queryKey: queryKeys.cycle(), type: "inactive" });
  await Promise.all([
    invalidateKeys(queryClient, [
      ...cycleDependentKeys,
      queryKeys.dashboardSnapshot(),
      queryKeys.dailyDigest(),
      queryKeys.emergencyCard(),
    ]),
    refetchInactiveDailyReads(queryClient),
  ]);
}

/**
 * The ONE blessed entry point for any intake-affecting medication write. It
 * pairs the dependent-key bundle invalidation with the forced inactive
 * refetch so a taken / skipped / edited / deleted / imported dose clears the
 * Today hero and the dashboard the instant it is recorded — never after the
 * 120 s poll or a hard reload.
 *
 * Route EVERY medication mutation through this instead of calling
 * `invalidateKeys(queryClient, medicationDependentKeys)` directly. The bundle
 * cannot express `refetchType`, so a bare invalidation only refetches MOUNTED
 * queries; the digest and snapshot are typically unmounted while the user is
 * on the medications page (the "Take all due" repro) or a detail page, so
 * they were marked stale but never refetched. This helper closes that gap in
 * one call. The class it closes — a bundle invalidation that never refetches
 * the unmounted daily reads — has recurred three times (v1.16.11, v1.29.1,
 * v1.32.19); `daily-reads-refetch-guard.test.ts` now fails CI if a new site
 * invalidates the bundle without the paired refetch.
 *
 * The server intake routes already hard-evict the `${userId}|` analytics
 * prefix, so the refetch this triggers returns post-write data immediately —
 * no server change is needed at any call site.
 *
 * Sites that need to invalidate an EXTRA key alongside the bundle (the
 * dose-history ledger's own window key) keep their `invalidateKeys([...bundle,
 * localKey])` call and add `refetchInactiveDailyReads(queryClient)` directly;
 * the guard accepts either form.
 */
export async function invalidateMedicationReads(
  queryClient: QueryClient,
): Promise<void> {
  await invalidateKeys(queryClient, medicationDependentKeys);
  await refetchInactiveDailyReads(queryClient);
}

/**
 * Keys invalidated by any seizure-diary write (#1368).
 *
 * A rescue dose also writes an intake on its as-needed medication, so the
 * medication reads evict with the diary; and an open day or the timeline
 * would otherwise keep showing the write's old state.
 */
export const seizureDependentKeys = [
  queryKeys.seizures(),
  queryKeys.medications(),
  queryKeys.dayRoot(),
  queryKeys.timelineRoot(),
];

/**
 * Keys invalidated by any imaging-exam write (#1672). An exam files vault
 * documents, and a new upload from the exam lands in the vault, so the
 * document reads evict with it.
 */
export const imagingDependentKeys = [
  queryKeys.imaging(),
  queryKeys.documents(),
];

/** Reads an import or a sync cannot change: account, settings, operator. */
const NOT_RECORD_DATA: ReadonlySet<unknown> = new Set([
  queryKeys.authMe()[0],
  "admin",
  "settings",
  "import",
]);

/**
 * After an import or a sync wrote an unknown mix of records: mark every read
 * of the record stale and refetch the start page's cells. The bundles above
 * name what one kind of write changes; a file can carry all of them.
 */
export async function invalidateAfterBulkWrite(
  queryClient: QueryClient,
): Promise<void> {
  await queryClient.invalidateQueries({
    predicate: ({ queryKey }) => !NOT_RECORD_DATA.has(queryKey[0]),
  });
  await refetchInactiveDailyReads(queryClient);
}
