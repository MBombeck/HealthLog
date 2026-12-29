/**
 * Google Health sleep-bundle sync (v1.27.0).
 *
 * Reads sleep sessions from the `sleep.readonly` Restricted bundle and maps each
 * into per-SEGMENT `SLEEP_DURATION` rows via `mapSleepSession` (one row per stage
 * segment; `measuredAt = that segment's END` instant; harmonised onto the shared
 * `SleepStage` enum IN_BED/AWAKE/ASLEEP/REM/CORE/DEEP that the night-total +
 * hypnogram readers already consume for WHOOP / Apple). Google carries a real
 * per-segment series, so the rows lay each block at its true clock time (a
 * MEASURED timeline, not reconstructed). Upserts as `source = GOOGLE_HEALTH`.
 *
 * Each segment carries the `sleepStage` axis and a fieldTag keyed on the STABLE
 * session anchor plus the segment's own start —
 * `<session-anchor>:sleep:<segment-start>` — so a re-scored night overwrites in
 * place instead of minting parallel duplicate rows the night-total would then
 * double-count. A 24 h overlap covers Google's after-the-fact re-score, and
 * `replaceStaleGoogleHealthSleep` clears anything an earlier scoring left in the
 * night's window before the fresh set upserts.
 *
 * A per-data-class 403 soft-skips the resource — the sleep bundle is granted
 * independently of activity / metrics in the Google consent flow.
 */
import {
  GOOGLE_HEALTH_ACTIVITY_PAGE_SIZE,
  fetchDataPoints,
} from "./data-points";
import { GOOGLE_HEALTH_DATA_TYPES, mapSleepSessionDetailed } from "./mappers";
import {
  getValidToken,
  googleHealthTokenSource,
  handleCollectionFetchError,
  noteHardFailure,
  runGoogleHealthCollection,
  replaceStaleGoogleHealthSleep,
  upsertGoogleHealthMeasurements,
  type GoogleHealthMeasurementUpsert,
  type GoogleHealthResourceSyncOptions,
  type GoogleHealthSleepReplaceWindow,
} from "./sync-core";
import { annotate, getEvent } from "@/lib/logging/context";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import { maybeEnqueueMorningRefresh } from "@/lib/daily/morning-refresh-trigger";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

export async function syncUserSleep(
  userId: string,
  opts: GoogleHealthResourceSyncOptions = {},
): Promise<number> {
  return runGoogleHealthCollection("sleep", () =>
    syncSleepSessions(userId, opts),
  );
}

/**
 * Each window's keep-set: every fresh row of the fetch that lies inside the
 * window, whichever session produced it. Google can report two sessions over
 * the same stretch of a night (two sources, or a nap inside the main sleep),
 * and a window that protected only its own session's rows tombstoned the
 * other session's rows on every sync, for the upsert to bring them straight
 * back.
 *
 * Only rows inside the window, not the whole fetch: the sweep can only reach
 * rows whose `measuredAt` lies in the window, so a fresh id from another
 * night protects nothing there. Handing every window the whole fetch's ids
 * made a full backfill send one query per night, each carrying every segment
 * id of the history, tens of thousands of bound values per query, over
 * Postgres's limit and blocking the process while each one was built. A
 * stored row whose fresh copy moved out of the window (a re-score shifted the
 * segment) is tombstoned here and revived by the upsert that follows, which
 * matches tombstoned rows by externalId.
 */
export function protectFreshRowsInWindows(
  windows: GoogleHealthSleepReplaceWindow[],
  readings: Array<{ externalId: string; measuredAt: Date }>,
): GoogleHealthSleepReplaceWindow[] {
  const byTime = readings
    .map((r) => ({ id: r.externalId, at: r.measuredAt.getTime() }))
    .sort((a, b) => a.at - b.at);
  // First index whose time is at or after `t`.
  const lowerBound = (t: number) => {
    let lo = 0;
    let hi = byTime.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (byTime[mid]!.at < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return windows.map((w) => {
    if (!w.windowStart || !w.windowEnd) return w;
    const startMs = w.windowStart.getTime();
    const endMs = w.windowEnd.getTime();
    const keep = new Set(w.keepIds);
    for (let i = lowerBound(startMs); i < byTime.length; i++) {
      if (byTime[i]!.at > endMs) break;
      keep.add(byTime[i]!.id);
    }
    return { ...w, keepIds: [...keep] };
  });
}

async function syncSleepSessions(
  userId: string,
  opts: GoogleHealthResourceSyncOptions,
): Promise<number> {
  const tokenInfo = await getValidToken(userId);
  if (!tokenInfo) return 0;

  // Sleep-segment timestamps can arrive offset-less; anchor them against the
  // user's stored zone so a near-midnight segment END lands on the correct
  // wake-day rather than being shifted by the process zone.
  const tz = await resolveUserTimezone(userId);

  // Cycle-wide watermark snapshotted once by `syncUserGoogleHealth`; undefined
  // on a full/backfill run.
  const start = opts.start;

  let points: Record<string, unknown>[];
  try {
    points = await fetchDataPoints(
      GOOGLE_HEALTH_DATA_TYPES.sleep,
      googleHealthTokenSource(userId, tokenInfo),
      "fetchSleep",
      { start, pageSize: GOOGLE_HEALTH_ACTIVITY_PAGE_SIZE },
    );
  } catch (err) {
    return handleCollectionFetchError("fetchSleep", userId, err);
  }

  const readings: GoogleHealthMeasurementUpsert[] = [];
  const replaceWindows: GoogleHealthSleepReplaceWindow[] = [];
  // Segments whose stage label the mapper does not know are skipped, so the
  // night total reads short by them. Counted across the page for the wide
  // event, with the labels, so a new upstream stage shows up instead of
  // quietly shortening nights.
  let unknownStageSegments = 0;
  const unknownStageLabels = new Set<string>();
  for (const point of points) {
    // Per-session throw-guard (mapper parity with sync-metrics): a single
    // malformed session must not abort the sibling sessions in the same page.
    // The ledger entry still fails the cycle so the watermark holds and the
    // bad point is re-fetched rather than silently lost past the overlap.
    let session: ReturnType<typeof mapSleepSessionDetailed>;
    try {
      session = mapSleepSessionDetailed(point, tz);
    } catch (err) {
      getEvent()?.addWarning(
        `google-health: sleep session map failed for ${userId}: ${err}`,
      );
      noteHardFailure("mapSleepSession");
      continue;
    }
    unknownStageSegments += session.unknownStageSegments;
    for (const label of session.unknownStageLabels) {
      if (unknownStageLabels.size < 5) unknownStageLabels.add(label);
    }
    if (session.rows.length === 0) continue;
    for (const m of session.rows) {
      readings.push({
        type: m.type,
        value: m.value,
        unit: m.unit,
        measuredAt: m.measuredAt,
        externalId: m.fieldTag,
        sleepStage: m.sleepStage ?? null,
      });
    }
    // Clean any stale rows a prior re-score left in this night's window before
    // the fresh set upserts — so a re-scored night reads its true total rather
    // than the sum of the old and the re-scored copies.
    replaceWindows.push({
      windowStart: session.windowStart,
      windowEnd: session.windowEnd,
      keepIds: session.rows.map((m) => m.fieldTag),
    });
  }

  await replaceStaleGoogleHealthSleep(
    userId,
    protectFreshRowsInWindows(replaceWindows, readings),
    { deferRollup: opts.deferRollup },
  );

  const { imported, inserted } = await upsertGoogleHealthMeasurements(
    userId,
    readings,
    {
      deferRollup: opts.deferRollup,
    },
  );
  // `markSynced` is owned by the orchestrator (`syncUserGoogleHealth`).

  // Trigger the debounced morning refresh on a last-night segment landing
  // (mirrors the Withings / WHOOP / Apple seams). Google Health is a first-
  // class sleep transport, so without this a Google-Health user's morning
  // refresh never fired and their day stayed stuck at the 04:30 pre-pass.
  fireAndForget(
    () =>
      maybeEnqueueMorningRefresh(
        userId,
        inserted
          .filter((r) => r.type === "SLEEP_DURATION")
          .map((r) => r.measuredAt),
      ),
    { action: "daily.morning_refresh.enqueue" },
  );

  annotate({
    action: { name: "googleHealth.sleep.sync", details: { imported } },
    meta: {
      unknown_stage_segments: unknownStageSegments,
      ...(unknownStageSegments > 0
        ? { unknown_stage_labels: [...unknownStageLabels].join(",") }
        : {}),
    },
  });
  return imported;
}
