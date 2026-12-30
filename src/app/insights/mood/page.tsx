import {
  dehydrate,
  HydrationBoundary,
  QueryClient,
} from "@tanstack/react-query";

import { unstable_rethrow } from "next/navigation";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { resolveServerLocale } from "@/lib/i18n/server-locale";
import { getUnswitchedSession } from "@/lib/auth/acting-carrier";
import { buildMoodDailySeries } from "@/lib/analytics/mood-series";
import {
  cached,
  cachedSwr,
  dayCellKey,
  caches,
  type ServerCache,
} from "@/lib/cache/server-cache";
import {
  fetchMoodAggregates,
  moodInsightsWire,
  type MoodAggregates,
} from "@/lib/insights/mood-aggregates";
import type { MoodDailySeries } from "@/lib/analytics/mood-series";
import { settleWithin } from "@/lib/async/settle-within";
import { resolveModuleMap } from "@/lib/modules/gate";
import { queryKeys } from "@/lib/query-keys";

import InsightsMoodPageClient from "./page-client";
import { envFlag } from "@/lib/env";

/**
 * How long the first HTML waits for the two reads. Both are cached per user
 * (the aggregate stale-while-revalidate), so a warm visit answers in a few
 * milliseconds; a cold aggregate can take longer than a reader should wait
 * for a blank page, and then the client's own fetch takes over.
 */
const PREFETCH_BUDGET_MS = 1_500;

function withinBudget<T>(work: Promise<T>): Promise<T | null> {
  return settleWithin(work, PREFETCH_BUDGET_MS, null).catch(() => null);
}

/**
 * Thin RSC wrapper around the (client) mood insights page.
 *
 * The page's first paint is the mood calendar over the line chart. Both read
 * their own endpoint after hydrate, and the calendar's aggregate is the
 * slower of the two, so the chart used to paint first and the calendar pushed
 * it down when it landed. This wrapper runs the SAME two reads the routes run
 * (`moodInsightsWire` over the cached aggregate, `buildMoodDailySeries` over
 * its cache) in parallel during SSR and hands both to TanStack, so the two
 * appear together in the first client frame. The client page still gates the
 * pair on each other, which is what keeps them together when this wrapper
 * steps aside.
 *
 * Contract notes (the `/mood` wrapper's, unchanged):
 *  - the seeded keys are exactly the client's (`moodInsights()`,
 *    `moodAnalytics()`), and each value is JSON-round-tripped into the wire
 *    shape the client `queryFn` reads — never a Date-carrying sibling;
 *  - module-gate parity: nothing is prefetched when `modules.mood` is off;
 *  - record identity: `getUnswitchedSession()` answers null while the browser
 *    acts on somebody else's record, so a delegate's own mood never seeds a
 *    page opened on the owner's record;
 *  - fail-soft and time-boxed: no session, a lookup hiccup or a slow cold
 *    aggregate renders the page exactly as the client path would.
 */
export default async function InsightsMoodPage() {
  // The e2e server turns every SSR prefetch off so its route mocks, which
  // only see CLIENT fetches, keep governing what the page paints.
  if (!envFlag("DASHBOARD_SSR_PREFETCH", { unset: true })) {
    return <InsightsMoodPageClient />;
  }

  let dehydratedState = null;
  try {
    const session = await getUnswitchedSession();
    if (session) {
      const { user } = session;
      const modules = await resolveModuleMap(user.id);
      if (modules.mood !== false) {
        const [aggregates, series] = await Promise.all([
          withinBudget(
            cachedSwr(
              caches.moodInsights as ServerCache<MoodAggregates>,
              dayCellKey(user.id, user.timezone),
              () => fetchMoodAggregates(user.id),
            ),
          ),
          withinBudget(
            cached(
              caches.moodAnalytics as ServerCache<MoodDailySeries>,
              user.id,
              () => buildMoodDailySeries(user.id),
            ),
          ),
        ]);
        const queryClient = new QueryClient();
        // The same resolution `/api/mood/insights` makes, so the prefetched
        // labels are the ones the client would have fetched.
        const translator = getServerTranslator(
          await resolveServerLocale({ userLocale: user.locale ?? null }),
        );
        if (aggregates) {
          queryClient.setQueryData(
            queryKeys.moodInsights(),
            JSON.parse(
              JSON.stringify(
                moodInsightsWire(aggregates, 365, (key) => translator.t(key)),
              ),
            ),
          );
        }
        if (series) {
          queryClient.setQueryData(
            queryKeys.moodAnalytics(),
            JSON.parse(
              JSON.stringify({
                entries: series.entries,
                summary: series.summary,
              }),
            ),
          );
        }
        if (aggregates || series) dehydratedState = dehydrate(queryClient);
      }
    }
  } catch (error) {
    // A redirect or not-found from the session resolve (the second-factor
    // confinement sends a page to `/enroll-mfa`) is the answer, not a failure.
    unstable_rethrow(error);
    // Prefetch is an accelerator, never a gate — the client path stands.
  }

  if (dehydratedState === null) {
    return <InsightsMoodPageClient />;
  }
  return (
    <HydrationBoundary state={dehydratedState}>
      <InsightsMoodPageClient />
    </HydrationBoundary>
  );
}
