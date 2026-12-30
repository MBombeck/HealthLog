import {
  dehydrate,
  HydrationBoundary,
  QueryClient,
} from "@tanstack/react-query";

import { unstable_rethrow } from "next/navigation";
import { getUnswitchedSession } from "@/lib/auth/acting-carrier";
import { readDashboardSnapshotCached } from "@/lib/dashboard/snapshot-read";
import {
  computeBatchWindow,
  deriveBatchChartTypes,
  type BatchWindow,
} from "@/lib/dashboard/batch-chart-types";
import { resolveDashboardLayout } from "@/lib/dashboard-layout";
import { settleWithin } from "@/lib/async/settle-within";
import { loadDailyDigest } from "@/lib/daily/load-digest";
import { offersSleepAsk } from "@/lib/daily/sleep-rating-ask";
import { loadDailyMorning, settleTodayPair } from "@/lib/daily/morning-load";
import { readSeriesBatch } from "@/lib/measurements/series-batch-read";
import { readRecoveryKit } from "@/lib/recovery/kit";
import { queryKeys } from "@/lib/query-keys";
import type { MeasurementType } from "@/generated/prisma/client";

import DashboardPageClient from "./page-client";
import { isDemoMode } from "@/lib/demo-mode";
import { envFlag } from "@/lib/env";

/**
 * Soft budget on the cold-day digest and morning prefetch, shared by both. `loadDailyDigest`'s only
 * heavy input is the `daily-digest-extras` SWR cell: on the FIRST digest read
 * of a user's local day it rebuilds the streak scan + intraday-pulse read cold
 * (low hundreds of ms). Racing it against this budget bounds the worst-case
 * TTFB regression — the abandoned work still runs to completion and warms the
 * SWR cell, so the client fetch that follows a skipped dehydrate lands warm.
 */
const DIGEST_SOFT_BUDGET_MS = 400;

/**
 * Thin RSC wrapper around the (client) dashboard page.
 *
 * The measured first-load gap on `/` was never the server: FCP painted the
 * SSR skeleton shell at ~1.8 s but LCP landed at ~5.5 s (mobile-throttled)
 * because the real above-the-fold content waited for the full JS download +
 * hydrate + CLIENT-side fetches. This wrapper runs the same cached reads the
 * routes use during SSR and hands them to TanStack through `HydrationBoundary`,
 * so the first HTML already carries real content and the mounted cells start
 * warm instead of skeleton-first:
 *
 *  - the dashboard snapshot (`/api/dashboard/snapshot`) — every tile;
 *  - the Today digest (`/api/daily/digest` → `loadDailyDigest`) and the
 *    morning read (`/api/daily/morning` → `loadDailyMorning`), together under
 *    one budget and seeded both or neither: the morning block renders from
 *    the two, and a page that seeded one would paint the fallback hero and
 *    then swap in the morning sentence after hydration;
 *  - the batched chart series (`/api/measurements/series-batch` →
 *    `readSeriesBatch`) — the chart row;
 *  - for an admin, the recovery-kit status (`/api/admin/recovery-kit`) — the
 *    banner above the hero.
 *
 * Contract notes:
 *  - Query keys come ONLY from the central factory. Every dehydrated VALUE is
 *    JSON-round-tripped so the hydrated shape is exactly what the client
 *    `queryFn` would produce from the wire ((await res.json()).data — Dates as
 *    ISO strings), never a Date-carrying sibling that poisons the cell.
 *  - The batched-series key is the crux: the CSV type list comes from the
 *    SHARED `deriveBatchChartTypes` over the SAME snapshot payload, and the ISO
 *    window from `computeBatchWindow(now, user.timezone)` threaded to the
 *    client as the `batchWindow` prop. Server and client build the identical
 *    key by construction, so the prefetched slice lands instead of refetching.
 *  - The digest is the day's data and belongs to no module (the `insights`
 *    key is AI analysis, which the digest omits on its own), so it is
 *    prefetched for every account, as the client fetches it for every account.
 *  - Record identity: the session comes from `getUnswitchedSession()`, which
 *    answers null while the browser is acting on somebody else's record. Every
 *    read below scopes to `user`, and under a switch `user` is the DELEGATE —
 *    so the snapshot, the digest and the widget layout would seed one person's
 *    numbers under a banner naming another. Since those three became delegable
 *    reads the client's refetch does correct it, which makes the failure a
 *    flash of the wrong person's dashboard rather than a permanent one; that
 *    is a smaller bug and not a different one, so the accessor still steps
 *    aside here. Its docblock carries the full argument, including why
 *    resolving the owner here instead is the worse answer.
 *  - Fail-soft: no session, an active switch, a builder hiccup, or a DB blip
 *    renders the page exactly as before this wrapper existed — the client cells
 *    own the fetch. Each prefetch is independent; one failing never blocks the
 *    others.
 */
export default async function DashboardPage() {
  // `DEMO_MODE` is a server-only env var; resolved here and threaded in, as
  // the layout does for the shell.
  const demoMode = isDemoMode();
  // Operator/test escape hatch: `DASHBOARD_SSR_PREFETCH=false` renders the
  // pure client-fetch dashboard (pre-prefetch behaviour). The e2e server
  // sets it so Playwright route mocks — which only see CLIENT fetches —
  // keep governing what the dashboard paints. It gates EVERY prefetch below.
  if (!envFlag("DASHBOARD_SSR_PREFETCH", { unset: true })) {
    return <DashboardPageClient demoMode={demoMode} />;
  }
  let dehydratedState = null;
  let batchWindow: BatchWindow | undefined;
  try {
    const session = await getUnswitchedSession();
    if (session) {
      const { user } = session;
      const { body, locale } = await readDashboardSnapshotCached(user);
      // Match the client cell's wire shape exactly (JSON semantics, ISO
      // date strings) — same-key-different-shape is silent cache poison.
      const wireBody = JSON.parse(JSON.stringify(body)) as unknown as Record<
        string,
        unknown
      >;
      const queryClient = new QueryClient();
      queryClient.setQueryData(queryKeys.dashboardSnapshot(locale), wireBody);
      queryClient.setQueryData(queryKeys.dashboardWidgets(), wireBody.layout);
      // The mood chart's series rides the mood tile (same engine as
      // `/api/mood/analytics`); seeded with readings only, where the tile's
      // summary is the route's.
      const mood = (
        wireBody.tiles as
          { mood?: { entries: unknown[]; summary: unknown } } | undefined
      )?.mood;
      if (mood?.summary && mood.entries.length > 0) {
        queryClient.setQueryData(queryKeys.moodAnalytics(), {
          entries: mood.entries,
          summary: mood.summary,
        });
      }

      // The profile-tz window is computed ONCE and threaded to the client so
      // the batched-series key matches byte-for-byte.
      batchWindow = computeBatchWindow(new Date(), user.timezone);

      const seriesTypes = deriveBatchChartTypes(
        resolveDashboardLayout(wireBody.layout),
        (
          wireBody.tiles as {
            summaries?: Record<string, { count?: number }>;
          }
        )?.summaries,
      );

      // Digest and morning carry a soft budget (cold-day cells rebuild);
      // series is a warm rollup read (< 100 ms) with none. All fail soft to
      // `undefined`. The two Today reads run side by side, not one after the
      // other, so the budget covers both at once.
      const now = new Date();
      // The digest route's own answer for a browser session on its own
      // record, which this is: the admin question and the night rating are
      // asked here too, so the first paint already holds them.
      const digestWork = loadDailyDigest(user, now, {
        adminAsks: true,
        sleepAsk: offersSleepAsk({
          authMethod: "cookie",
          grantId: null,
          declared: null,
        }),
        bpWeekAsk: true,
        topicalVerb: true,
      }).catch(() => undefined);
      const morningWork = loadDailyMorning(user, now).catch(() => undefined);
      const seriesWork =
        batchWindow && seriesTypes.length > 0
          ? readSeriesBatch(
              user.id,
              seriesTypes as MeasurementType[],
              new Date(batchWindow.from),
              new Date(batchWindow.to),
            )
              .then((result) => result.series)
              .catch(() => undefined)
          : Promise.resolve(undefined);

      // The recovery-kit banner sits above the hero for an admin whose kit is
      // due. Fetched only after hydration, it pushed the whole page down
      // once it arrived (the dashboard's layout shift) and was its largest
      // text, so its paint was the page's LCP. Seeded here, it is in the
      // first HTML. Admin only, as the route is; instance-wide, not a record.
      const recoveryKitWork =
        user.role === "ADMIN"
          ? readRecoveryKit().catch(() => undefined)
          : Promise.resolve(undefined);

      const [digest, morning, series, recoveryKit] = await Promise.all([
        settleWithin(digestWork, DIGEST_SOFT_BUDGET_MS, undefined),
        settleWithin(morningWork, DIGEST_SOFT_BUDGET_MS, undefined),
        seriesWork,
        recoveryKitWork,
      ]);
      if (recoveryKit !== undefined) {
        queryClient.setQueryData(
          queryKeys.adminRecoveryKit(),
          JSON.parse(JSON.stringify(recoveryKit)),
        );
      }

      // Both or neither (see above), JSON-round-tripped to the client wire
      // shape before seeding. Over the budget the block is a skeleton in the
      // server render and in the first client pass alike, and fills at once.
      const today = settleTodayPair(digest, morning);
      if (today !== null) {
        queryClient.setQueryData(
          queryKeys.dailyDigest(),
          JSON.parse(JSON.stringify(today.digest)),
        );
        queryClient.setQueryData(
          queryKeys.dailyMorning(),
          JSON.parse(JSON.stringify(today.morning)),
        );
      }
      // `series` is only ever set when `batchWindow` was (snapshot mode) — the
      // explicit `batchWindow` guard just narrows the type for the key build.
      if (series !== undefined && batchWindow) {
        queryClient.setQueryData(
          queryKeys.chartSeriesBatch(
            seriesTypes.join(","),
            batchWindow.from,
            batchWindow.to,
          ),
          JSON.parse(JSON.stringify(series)),
        );
      }

      dehydratedState = dehydrate(queryClient);
    }
  } catch (error) {
    // A redirect or not-found from the session resolve (the second-factor
    // confinement sends a page to `/enroll-mfa`) is the answer, not a failure.
    unstable_rethrow(error);
    // Prefetch is an accelerator, never a gate — the client path stands.
  }

  if (dehydratedState === null) {
    return (
      <DashboardPageClient batchWindow={batchWindow} demoMode={demoMode} />
    );
  }
  return (
    <HydrationBoundary state={dehydratedState}>
      <DashboardPageClient batchWindow={batchWindow} demoMode={demoMode} />
    </HydrationBoundary>
  );
}
