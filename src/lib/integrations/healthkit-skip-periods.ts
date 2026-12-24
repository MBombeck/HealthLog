/**
 * `skipBundles` on `GET /api/integrations/healthkit` (#300 of the iOS app):
 * which app's Apple Health samples the iPhone leaves out, for which types and
 * which span of time, because a direct integration delivered them.
 *
 * What counts is delivered data, not the bare connection. A span opens while
 * the integration is connected, working and has delivered the type within the
 * last two weeks, at the first reading of the current unbroken run: a pause of
 * two weeks before it may be an old disconnect only the phone has readings
 * for. It closes at the last reading once that stops being true: disconnected,
 * a fresh sign-in needed, failing for a day, silent, or the person switched
 * the metric off. A type the provider's plan withholds never delivers, so it
 * is never named. Where the server cannot tell, the phone sends more.
 *
 * Both bounds are stored and never move, because the phone acts on them: it
 * skipped what the span covers, and once `until` is set it reads everything
 * after it from Apple Health again. A computed bound would follow a deletion
 * or a late backfill and leave days neither side holds. When deliveries
 * resume a new span opens after the old one's end; the gap between the two
 * stays the phone's to fill. That holds for a pause nobody read in as well:
 * an open span only runs on while the readings since the last read do.
 *
 * Systolic and diastolic are one reading, so they share one span: it is
 * stored once, under `BLOOD_PRESSURE_SYS`, and only where both halves came.
 *
 * The spans are kept at read time, since they record what the phone is told.
 * A failed read throws: an empty list would say "leave nothing out" and make
 * the phone send years of readings the account already has.
 */
import { prisma } from "@/lib/db";
import type {
  HealthKitSkipPeriod,
  MeasurementSource,
  MeasurementType,
} from "@/generated/prisma/client";
import { APPLE_HEALTH_TYPE_MAP } from "@/lib/measurements/apple-health-mapping";
import type { ConnectionHealth } from "@/lib/integrations/connection-health";
import { loadConnectionFacts } from "@/lib/integrations/connection-health-load";
import {
  INTEGRATION_BUNDLES,
  LEFT_OUT_BY_APP,
} from "@/lib/integrations/direct-integrations";
import { getMeasurementFreshnessBySource } from "@/lib/integrations/metric-freshness";
import { METRIC_QUIET_AFTER_MS } from "@/lib/integrations/sync-verdict";
import { loadSyncExclusions } from "@/lib/sync-exclusions/filter";

/** One span an app's samples of `types` are left out for. */
export interface SkipBundle {
  bundleId: string;
  /** HealthKit identifiers as the batch route takes them, sorted. */
  types: string[];
  since: string;
  /** Absent while the integration delivers. */
  until?: string;
}

/** Provider trouble shorter than this closes nothing. */
const PROVIDER_ERROR_GRACE_MS = 24 * 60 * 60 * 1000;

const SYS: MeasurementType = "BLOOD_PRESSURE_SYS";
const DIA: MeasurementType = "BLOOD_PRESSURE_DIA";

/** The type a metric's span is stored under. */
const spanTypeOf = (type: MeasurementType) => (type === DIA ? SYS : type);

/** The types one span covers. */
const typesOfSpan = (type: MeasurementType) =>
  type === SYS ? [SYS, DIA] : [type];

/** The HealthKit identifiers a span names, by the type it is stored under. */
const IDENTIFIERS_BY_SPAN: ReadonlyMap<MeasurementType, readonly string[]> =
  (() => {
    const out = new Map<MeasurementType, string[]>();
    for (const [hkIdentifier, { measurementType }] of Object.entries(
      APPLE_HEALTH_TYPE_MAP,
    )) {
      if (!LEFT_OUT_BY_APP.has(measurementType)) continue;
      const span = spanTypeOf(measurementType);
      out.set(span, [...(out.get(span) ?? []), hkIdentifier]);
    }
    return out;
  })();

/** Whether a connection in this state still delivers. */
export function connectionDelivers(
  health: Pick<ConnectionHealth, "state" | "reason" | "since"> | null,
  now: Date,
): boolean {
  if (!health) return false;
  if (health.state === "ok" || health.state === "limited") return true;
  if (health.reason !== "provider_errors" || !health.since) return false;
  return now.getTime() - Date.parse(health.since) < PROVIDER_ERROR_GRACE_MS;
}

const keyOf = (source: string, type: string) => `${source}:${type}`;

/** The spans as the wire carries them, one entry per app and span. */
export function skipBundlesOf(
  periods: ReadonlyArray<
    Pick<HealthKitSkipPeriod, "source" | "type" | "since" | "until">
  >,
): SkipBundle[] {
  const out = new Map<string, SkipBundle>();
  for (const { source, bundleIds } of INTEGRATION_BUNDLES) {
    for (const bundleId of bundleIds) {
      for (const period of periods) {
        if (period.source !== source) continue;
        const since = period.since.toISOString();
        const until = period.until?.toISOString();
        const key = `${bundleId}|${since}|${until ?? ""}`;
        const entry: SkipBundle = out.get(key) ?? {
          bundleId,
          types: [],
          since,
          ...(until ? { until } : {}),
        };
        entry.types.push(...(IDENTIFIERS_BY_SPAN.get(period.type) ?? []));
        out.set(key, entry);
      }
    }
  }
  return [...out.values()]
    .filter((entry) => entry.types.length > 0)
    .map((entry) => ({ ...entry, types: entry.types.sort() }))
    .sort(
      (a, b) =>
        a.bundleId.localeCompare(b.bundleId) ||
        a.since.localeCompare(b.since) ||
        a.types[0]!.localeCompare(b.types[0]!),
    );
}

/**
 * The first reading of the current unbroken run of a type from a source: the
 * youngest reading with nothing in the two weeks before it, `after` excluded.
 */
async function startOfCurrentRun(
  userId: string,
  source: MeasurementSource,
  type: MeasurementType,
  after: Date,
): Promise<Date | null> {
  // Parameter-bound throughout; the enum casts are literal SQL.
  const rows = await prisma.$queryRaw<Array<{ measured_at: Date }>>`
    SELECT "measured_at"
    FROM (
      SELECT m."measured_at",
             lag(m."measured_at") OVER (ORDER BY m."measured_at") AS "previous"
      FROM "measurements" m
      WHERE m."user_id" = ${userId}
        AND m."type" = ${type}::"measurement_type"
        AND m."source" = ${source}::"measurement_source"
        AND m."deleted_at" IS NULL
        AND m."measured_at" > ${after}
    ) AS runs
    WHERE "previous" IS NULL
       OR "measured_at" - "previous"
          > ${METRIC_QUIET_AFTER_MS / 1000}::float8 * interval '1 second'
    ORDER BY "measured_at" DESC
    LIMIT 1
  `;
  return rows[0] ? new Date(rows[0].measured_at) : null;
}

/**
 * The last reading before the first pause of two weeks between `from` and
 * `to`, or null while the readings run on. A deleted reading was delivered too: without it
 * a deletion would read as a pause and the phone would bring it back.
 */
async function lastBeforePause(
  userId: string,
  source: MeasurementSource,
  type: MeasurementType,
  from: Date,
  to: Date,
): Promise<Date | null> {
  const rows = await prisma.$queryRaw<Array<{ previous: Date | null }>>`
    SELECT "previous"
    FROM (
      SELECT m."measured_at",
             lag(m."measured_at") OVER (ORDER BY m."measured_at") AS "previous"
      FROM "measurements" m
      WHERE m."user_id" = ${userId}
        AND m."type" = ${type}::"measurement_type"
        AND m."source" = ${source}::"measurement_source"
        AND m."measured_at" > ${from}
        AND m."measured_at" <= ${to}
    ) AS runs
    WHERE ("previous" IS NULL
           AND "measured_at" > ${new Date(from.getTime() + METRIC_QUIET_AFTER_MS)})
       OR "measured_at" - "previous"
          > ${METRIC_QUIET_AFTER_MS / 1000}::float8 * interval '1 second'
    ORDER BY "measured_at" ASC
    LIMIT 1
  `;
  if (!rows[0]) return null;
  return rows[0].previous ? new Date(rows[0].previous) : from;
}

/** Where a span's readings paused by `to`; the earlier half decides. */
async function pauseAfter(
  userId: string,
  period: Pick<HealthKitSkipPeriod, "source" | "type">,
  from: Date,
  to: Date,
): Promise<Date | null> {
  const ends = await Promise.all(
    typesOfSpan(period.type).map((type) =>
      lastBeforePause(userId, period.source, type, from, to),
    ),
  );
  const times = ends.flatMap((end) => (end ? [end.getTime()] : []));
  return times.length > 0 ? new Date(Math.min(...times)) : null;
}

/** The newest delivered reading per source and span type. */
function newestBySpan(
  freshness: ReadonlyMap<
    MeasurementSource,
    ReadonlyArray<{ type: string; lastSeenAt: string }>
  >,
): Map<string, { source: MeasurementSource; type: MeasurementType; at: Date }> {
  const out = new Map<
    string,
    { source: MeasurementSource; type: MeasurementType; at: Date }
  >();
  for (const [source, samples] of freshness) {
    const seen = new Map(
      samples.map((s) => [s.type, Date.parse(s.lastSeenAt)]),
    );
    for (const type of IDENTIFIERS_BY_SPAN.keys()) {
      const times = typesOfSpan(type).map((t) => seen.get(t));
      // A span both halves share ends where the first of them stops.
      if (times.some((t) => t === undefined)) continue;
      const at = new Date(Math.min(...(times as number[])));
      out.set(keyOf(source, type), { source, type, at });
    }
  }
  return out;
}

/**
 * Bring the account's spans up to date and answer them. Concurrent reads are
 * safe: a span closes once (`until: null` in the write) and one open span per
 * source and metric is a unique index.
 */
export async function loadHealthKitSkipBundles(
  userId: string,
  now: Date = new Date(),
): Promise<SkipBundle[]> {
  const readPeriods = () =>
    prisma.healthKitSkipPeriod.findMany({
      where: { userId },
      orderBy: [{ since: "asc" }, { id: "asc" }],
    });
  const [facts, periods, exclusions] = await Promise.all([
    loadConnectionFacts(
      userId,
      INTEGRATION_BUNDLES.map((i) => i.connection),
      now,
    ),
    readPeriods(),
    loadSyncExclusions(prisma, [userId]),
  ]);
  const delivering = new Set<MeasurementSource>(
    INTEGRATION_BUNDLES.filter(({ connection }) =>
      connectionDelivers(facts.get(connection)?.health ?? null, now),
    ).map((i) => i.source),
  );
  const switchedOff = new Set(
    (exclusions.get(userId) ?? [])
      .filter((rule) => rule.fromAt === null && rule.toAt === null)
      .map((rule) => keyOf(rule.source, rule.type)),
  );
  const open = periods.filter((p) => p.until === null);
  const newest = newestBySpan(
    await getMeasurementFreshnessBySource(userId, [
      ...new Set([...delivering, ...open.map((p) => p.source)]),
    ]),
  );
  const delivers = (
    source: MeasurementSource,
    type: MeasurementType,
    at: Date,
  ) =>
    delivering.has(source) &&
    !typesOfSpan(type).some((t) => switchedOff.has(keyOf(source, t))) &&
    now.getTime() - at.getTime() < METRIC_QUIET_AFTER_MS;
  let changed = false;

  /** The end of the last closed span per source and metric. */
  const endedAt = new Map<string, number>();
  const noteEnd = (period: HealthKitSkipPeriod, until: Date) => {
    const key = keyOf(period.source, period.type);
    endedAt.set(key, Math.max(endedAt.get(key) ?? 0, until.getTime()));
  };
  for (const period of periods) {
    if (period.until) noteEnd(period, period.until);
  }

  // Spans that still run, or end now.
  const running = new Set<string>();
  for (const period of open) {
    const key = keyOf(period.source, period.type);
    const from = period.lastDeliveredAt;
    const seen = newest.get(key)?.at;
    const last = seen && seen > from ? seen : from;
    const paused =
      last.getTime() - from.getTime() > METRIC_QUIET_AFTER_MS
        ? await pauseAfter(userId, period, from, last)
        : null;
    const ends = paused !== null || !delivers(period.source, period.type, last);
    const until = paused ?? last;
    if (ends) noteEnd(period, until);
    else running.add(key);
    if (!ends && last === from) continue;
    await prisma.healthKitSkipPeriod.updateMany({
      where: { id: period.id, until: null },
      data: { lastDeliveredAt: until, ...(ends ? { until } : {}) },
    });
    changed ||= ends;
  }

  // Metrics that deliver without an open span.
  const starts = [];
  for (const [key, { source, type, at }] of newest) {
    if (running.has(key) || !delivers(source, type, at)) continue;
    const after = new Date(endedAt.get(key) ?? 0);
    const runs = await Promise.all(
      typesOfSpan(type).map((t) => startOfCurrentRun(userId, source, t, after)),
    );
    if (runs.some((start) => start === null)) continue;
    const since = new Date(Math.max(...runs.map((start) => start!.getTime())));
    // Halves of a blood pressure that never overlap make no span.
    if (since > at) continue;
    starts.push({ userId, source, type, since, lastDeliveredAt: at });
  }
  if (starts.length > 0) {
    await prisma.healthKitSkipPeriod.createMany({
      data: starts,
      skipDuplicates: true,
    });
    changed = true;
  }

  return skipBundlesOf(changed ? await readPeriods() : periods);
}
