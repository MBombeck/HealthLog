/**
 * WHOOP cycle (day) sync. There is NO webhook for cycles — this is poll-only,
 * driven by the hourly fallback cron. Maps each scored cycle via `mapCycle`
 * (DAY_STRAIN + ENERGY_EXPENDITURE_KJ + the cycle's heart rate) onto the day
 * the cycle covers and upserts as `source = WHOOP`.
 *
 * Cycle id is an int64 (not a UUID); externalId = `cycle:<id>:<fieldTag>`.
 */
import { fetchCycles } from "./client";
import { mapCycle } from "./map";
import {
  getValidToken,
  incrementalStart,
  handleCollectionFetchError,
  markResourceSynced,
  resolveResourceCursor,
  upsertWhoopMeasurements,
  WHOOP_RECOVERY_SLEEP_OVERLAP_MS,
  type WhoopMeasurementUpsert,
} from "./sync-core";
import { prisma } from "@/lib/db";
import { resolveUserTimezone } from "@/lib/tz/resolver";

/**
 * The `resourceCursors` key that records a connection's cycle rows stand on
 * the day the cycle covers. Cycle rows used to stand at the cycle's start, the
 * sleep onset, which put a day's strain on the evening before. The 7-day
 * overlap moves the recent week on its own; older rows move only when the
 * whole history is read again. A connection without this key reads its whole
 * cycle history once (the externalId overwrite moves each row and refolds
 * both days), and the key is written after that read succeeds, so it happens
 * once per connection.
 */
export const WHOOP_CYCLE_DAY_MARK = "cycleDayAnchor";

function hasCycleDayMark(resourceCursors: unknown): boolean {
  return (
    !!resourceCursors &&
    typeof resourceCursors === "object" &&
    !Array.isArray(resourceCursors) &&
    WHOOP_CYCLE_DAY_MARK in resourceCursors
  );
}

async function markCycleDayAnchored(userId: string): Promise<void> {
  const iso = new Date().toISOString();
  await prisma.$executeRaw`
    UPDATE "whoop_connections"
    SET "resource_cursors" = jsonb_set(
          coalesce("resource_cursors", '{}'::jsonb),
          ARRAY[${WHOOP_CYCLE_DAY_MARK}],
          to_jsonb(${iso}::text),
          true
        )
    WHERE "user_id" = ${userId}
  `;
}

export async function syncUserCycle(
  userId: string,
  opts: { fullSync?: boolean } = {},
): Promise<number> {
  const tokenInfo = await getValidToken(userId);
  if (!tokenInfo) return 0;

  const connection = await prisma.whoopConnection.findUnique({
    where: { userId },
    select: { lastSyncedAt: true, resourceCursors: true },
  });
  if (!connection) return 0;

  // WHOOP re-scores a cycle THROUGH the day (day strain + energy accrue and
  // settle after the fact) and the collection filters on the cycle's own time
  // range, not on when it updated — so a narrow 1 h overlap could step the
  // cursor past a cycle still being revised and miss the final value. Ride the
  // same 7-day re-score overlap workout/recovery/sleep already use; one cycle
  // per day means ~7 records re-fetched per tick (one page), and the
  // `cycle:<id>:<fieldTag>` upsert keeps the overwrite idempotent.
  const marked = hasCycleDayMark(connection.resourceCursors);

  const start = incrementalStart(resolveResourceCursor(connection, "cycle"), {
    fullSync: opts.fullSync || !marked,
    overlapMs: WHOOP_RECOVERY_SLEEP_OVERLAP_MS,
  });

  let records: Awaited<ReturnType<typeof fetchCycles>>;
  try {
    records = await fetchCycles(tokenInfo.accessToken, { start });
  } catch (err) {
    return handleCollectionFetchError("cycle", userId, err);
  }

  const tz = await resolveUserTimezone(userId);
  const now = new Date();
  const readings: WhoopMeasurementUpsert[] = [];
  for (const c of records) {
    for (const m of mapCycle(c, tz, now)) {
      readings.push({
        type: m.type,
        value: m.value,
        unit: m.unit,
        measuredAt: m.measuredAt,
        externalId: `cycle:${c.id}:${m.fieldTag}`,
      });
    }
  }

  const imported = await upsertWhoopMeasurements(userId, readings);
  await markResourceSynced(userId, "cycle");
  if (!marked) await markCycleDayAnchored(userId);
  return imported;
}
