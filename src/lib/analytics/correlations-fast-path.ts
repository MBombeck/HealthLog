/**
 * v1.4.37 — probe-gated correlation hypothesis runner.
 *
 * The three pre-defined hypotheses (BP × medication compliance, mood ×
 * resting pulse, weight × weekday) need PAIRED day-level samples
 * across two streams. The pairing logic is not linearly composable
 * from DAY rollup buckets the way `count / min / max / mean` is, but
 * the only inputs the runners consume from the measurement stream are
 * **per-day means** for the three measurement types (SYS, PULSE,
 * WEIGHT). The rollup table carries those means as a first-class
 * column — when DAY-bucket coverage is present we can hydrate the
 * per-day-mean maps directly from `measurement_rollups` and skip the
 * raw chunked findMany walks against `measurements` entirely.
 *
 * Read shape (v1.4.37)
 * --------------------
 *   1. **Tightened window** — the previous helper read the trailing 30
 *      days. The v1.4.37 helper reads **28 days**. The Pearson +
 *      ANOVA runners require `n >= 20` paired samples so
 *      28 still satisfies the surface gate; the 2-day tighten removes
 *      ~7 % of the cold-pool read volume and lines the correlation
 *      window up with the dashboard's "trailing 4 weeks" tile shorthand.
 *      The meta-dict annotate carries `window_days: 28` as a sentinel
 *      so the UI / docs can quote the truthful window.
 *
 *   2. **Probe-gated SYS / WEIGHT** — when DAY-bucket coverage exists
 *      for both types the runner hydrates the per-day-mean / per-day
 *      weight maps from `measurement_rollups`. Each rollup row already
 *      carries the day's `mean` value computed by Postgres' `AVG`, so
 *      the pairing logic is byte-for-byte identical to the live path's
 *      "average the day's raw values" step. PULSE is intentionally NOT
 *      hydrated from the rollup tier — the mood × resting-pulse
 *      hypothesis scores the RESTING series (RESTING_HEART_RATE rows,
 *      else a low-percentile RAW-PULSE proxy), never the day-mean.
 *
 *   3. **Mood + medication intake + resting pulse** — no rollup equivalent today; both
 *      reads stay live regardless of coverage. The mood read is small
 *      (per-day entries, bounded by the 28-day window) and the
 *      medication intake read scales with active medications × 28 days
 *      so neither dominates the cost.
 *
 *   4. **Best-effort sentinel** — the route surface advertises a
 *      28-day correlation window. Older data (> 28 days) is
 *      intentionally NOT scanned on the cold critical path. The
 *      runner emits `degraded: false` on the happy path; downstream
 *      consumers can extend the window via a separate dedicated
 *      endpoint when richer historical context is needed.
 */
import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import { readRollupBuckets } from "@/lib/rollups/measurement-rollup-reads";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import {
  probeRollupCoverage,
  type RollupCoverageMap,
} from "@/lib/rollups/measurement-coverage";
import {
  correlateBpCompliance,
  correlateMoodPulse,
  correlateWeightWeekday,
  type CorrelationResult,
} from "@/lib/insights/correlations";
import { mergeRestingWithProxy } from "@/lib/analytics/resting-pulse";
import { readRestingPulseProxy } from "@/lib/analytics/resting-pulse-read";
import { isNearUtc, userDayKey } from "@/lib/tz/resolver";
import { wallClockInTz } from "@/lib/tz/wall-clock";
import { defaultLocale, type Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { TRACKED_INTAKE_EVENT_WHERE } from "@/lib/medications/intake-tracking";
import { COMPLIANCE_EVENT_SELECT } from "@/lib/medications/compliance-payload";
import { bpContinuityByDay } from "@/lib/insights/bp-continuity";
import { readScheduledMedications } from "@/lib/insights/comprehensive-overview/medication-compliance";
import { dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import type { UnitPreference } from "@/lib/measurements/display-transform";

/**
 * v1.4.37 — cold-path correlation window. Trim from 30 to 28 days
 * keeps the `n >= 20` Pearson gate comfortably reachable while shaving
 * two days off every read the runner issues. Kept as a constant so the
 * sentinel annotate and the SQL/Prisma WHERE clauses stay in lockstep.
 */
export const CORRELATION_WINDOW_DAYS = 28;

const CHUNK = 5000;

interface ChunkedRow {
  measuredAt: Date;
  value: number;
}

interface MoodRow {
  score: number;
  moodLoggedAt: Date;
}

export interface CorrelationHypothesesResult {
  bpCompliance: CorrelationResult;
  moodPulse: CorrelationResult;
  weightWeekday: CorrelationResult;
  /**
   * Sentinel — `true` when the runner's scan window was tightened
   * below the canonical surface (e.g. fell back to a partial read).
   * Today this is always `false`: the 28-day window is the canonical
   * surface. Reserved for a future "best-effort under load shedding"
   * branch.
   *
   * Reserved for the v1.5 load-shedding branch (pool-pressure
   * detector + shorter window fallback). Until then the field is
   * pinned to `false` by both branches and the
   * `meta.correlations.degraded` annotate carries the same value;
   * downstream consumers can already key on the field shape without
   * the load-shedding signal being live.
   */
  degraded: boolean;
  /** Window the runner actually scanned, in days. */
  windowDays: number;
  /** `"rollup"` when SYS / PULSE / WEIGHT rode the rollup-fast-path. */
  path: "rollup" | "live";
}

export interface CorrelationsFastPathInput {
  userId: string;
  userTz: string;
  now: Date;
  coverage?: RollupCoverageMap;
  /**
   * Reader's locale for the three hypotheses' narrated `interpretation`. The
   * correlation cards render these verbatim, so they must be localised. Defaults
   * to English.
   */
  locale?: Locale;
  /** Reader's mass unit system for the weight × weekday figures and sentence. */
  unitSystem: UnitPreference;
}

export async function computeCorrelationHypothesesFastPath(
  input: CorrelationsFastPathInput,
): Promise<CorrelationHypothesesResult> {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const { userId, userTz, now } = input;
  const { t } = getServerTranslator(input.locale ?? defaultLocale);
  const since = new Date(now.getTime() - CORRELATION_WINDOW_DAYS * DAY_MS);

  const coverage = input.coverage ?? (await probeRollupCoverage(userId));

  // v1.4.38 — cross-tz runtime guard. The rollup table buckets at
  // UTC midnight, while the per-event mood / intake streams below are
  // re-keyed via `userDayKey(..., userTz)`. For a user inside the +-3h
  // band around UTC (Europe + western Mid-Atlantic), the two keying
  // schemes line up on the same calendar day. Outside that band the
  // pairing slips by a day and the Pearson / ANOVA inputs miscorrelate.
  // The cheap fix: when the user is non-near-UTC, force the live path
  // so the SYS / PULSE / WEIGHT per-day means are re-keyed via the same
  // `userDayKey(measuredAt, userTz)` helper the mood / intake streams
  // use, guaranteeing day-key parity. A v1.5 follow-up will thread
  // `userTz` into `readRollupBuckets` so the rollup path also addresses
  // local-day buckets and this guard can come back down.
  const userNearUtc = isNearUtc(userTz, now);

  // v1.4.38.8 — gate only on the types this helper reads from the rollup
  // tier (SYS / WEIGHT). The prior `isFullyCovered &&` AND poisoned the
  // correlations fast-path with any unrelated brand-new type the user had
  // logged, even when those were fully covered. Per-type coverage is the
  // correct gate.
  //
  // v1.2.5 — PULSE is no longer hydrated from the rollup tier:
  // the mood × "resting pulse" hypothesis now scores the RESTING series
  // (RESTING_HEART_RATE rows, else a low-percentile PULSE proxy from RAW
  // samples), not the day-mean PULSE the rollup carries. A day-mean folds
  // in workout HR and inflates the "resting" figure for Apple-Health
  // users, so the rollup pulse-mean is structurally the wrong input here.
  const measurementsOnRollups =
    userNearUtc &&
    coverage.get("BLOOD_PRESSURE_SYS") === true &&
    coverage.get("WEIGHT") === true;

  let dailySysMean: Map<string, number>;
  let weightRows: ChunkedRow[];

  if (measurementsOnRollups) {
    // Rollup-fast-path. One indexed read per type against
    // `measurement_rollups`, projecting the per-day mean directly.
    //
    // The rollup table buckets at UTC midnight (`date_trunc('day', …)`
    // in Postgres). For a user whose display tz sits more than a few
    // hours from UTC the bucket's `bucketStart` can land on the
    // previous local calendar day relative to the same wall-clock
    // reading on the live path. Today the production tenant is
    // Berlin-centric (UTC+1/+2 → midnight UTC = 01:00/02:00 Berlin,
    // same calendar day) so the shift is benign. A v1.5 follow-up
    // could mint per-user-tz buckets if the discrepancy materialises
    // on a non-Berlin account; the n >= 20 surface gate absorbs the
    // single-day phase shift either way.
    // v1.11.2 — load the source-priority blob once and thread it into every
    // reader so the per-type fan-out doesn't re-query the user 3×.
    const priority = await loadUserSourcePriority(userId);
    const [sysBuckets, weightBuckets] = await Promise.all([
      readRollupBuckets(
        userId,
        "BLOOD_PRESSURE_SYS",
        "DAY",
        since,
        now,
        priority,
      ),
      readRollupBuckets(userId, "WEIGHT", "DAY", since, now, priority),
    ]);
    dailySysMean = new Map();
    for (const b of sysBuckets) {
      dailySysMean.set(userDayKey(b.bucketStart, userTz), b.mean);
    }
    // The weekday hypothesis needs the per-event weight series for
    // ANOVA — the runner expects one row per measurement so the group
    // counts reflect reality. Hydrate from buckets by emitting one
    // pseudo-row per bucket carrying the day's mean. For weight the
    // typical usage is one weigh-in per day, so the rollup shape is
    // already aligned; if a power user logged 3 weigh-ins on a single
    // Monday the rollup collapses them into one mean, which is the
    // statistically correct "this Monday's weight" datapoint anyway.
    weightRows = weightBuckets.map((b) => ({
      measuredAt: b.bucketStart,
      value: b.mean,
    }));
  } else {
    // Live fallback — chunked reads against the measurements table.
    const [sysRows, weightRowsLive] = await Promise.all([
      fetchSeriesChunked(userId, "BLOOD_PRESSURE_SYS", since),
      fetchSeriesChunked(userId, "WEIGHT", since),
    ]);
    dailySysMean = new Map();
    const sysBuckets = new Map<string, number[]>();
    for (const r of sysRows) {
      const key = userDayKey(r.measuredAt, userTz);
      const list = sysBuckets.get(key) ?? [];
      list.push(r.value);
      sysBuckets.set(key, list);
    }
    for (const [key, list] of sysBuckets.entries()) {
      const sum = list.reduce((s, v) => s + v, 0);
      dailySysMean.set(key, sum / list.length);
    }
    weightRows = weightRowsLive;
  }

  // v1.2.5 — the RESTING-pulse series the mood × pulse hypothesis scores
  // against: the RESTING_HEART_RATE rows, else the low-percentile daily PULSE
  // proxy (a day-mean folds in workout HR), folded in Postgres one row per
  // local day; it used to page every raw pulse row of the window into
  // memory. Keyed on the user's day like the mood / intake days below.
  const restingSamples = await fetchSeriesChunked(
    userId,
    "RESTING_HEART_RATE",
    since,
  );
  const { series: restingPulseSeries } = mergeRestingWithProxy({
    restingSamples,
    proxySamples:
      restingSamples.length === 0
        ? await readRestingPulseProxy({ userId, since, timeZone: userTz })
        : [],
    dayKeyOf: (d) => userDayKey(d, userTz),
  });
  // One resting figure per user-local day. RESTING_HEART_RATE can carry
  // more than one row/day (rare); last-write-wins is fine for a single
  // daily resting figure, and the proxy already emits one row per day.
  const dailyRestingPulse = new Map<string, number>();
  for (const s of restingPulseSeries) {
    dailyRestingPulse.set(userDayKey(s.measuredAt, userTz), s.value);
  }

  // Mood + intake — always live. Both reads are small (28-day window,
  // narrow projections) and neither has a rollup equivalent today.
  const [moodRows, intakeRows, scheduledMedications] = await Promise.all([
    prisma.moodEntry.findMany({
      // v1.7.0 sync — exclude tombstoned rows.
      where: { userId, deletedAt: null, moodLoggedAt: { gte: since } },
      select: { score: true, moodLoggedAt: true },
    }) as Promise<MoodRow[]>,
    prisma.medicationIntakeEvent.findMany({
      // v1.7.0 sync — exclude tombstoned rows.
      where: {
        userId,
        deletedAt: null,
        scheduledFor: { gte: since },
        // v1.39.1 (#1033) — compliance counts tracked medications only.
        ...TRACKED_INTAKE_EVENT_WHERE,
      },
      select: COMPLIANCE_EVENT_SELECT,
    }),
    readScheduledMedications(userId),
  ]);

  // ── Hypothesis 1: BP × medication compliance ────────────────
  // Each day's doses from the card's ledger: a skip counts for neither
  // side, a due dose with no row is missed, nothing due is no point.
  const dailyCompliance = bpContinuityByDay({
    medications: scheduledMedications,
    events: intakeRows,
    from: since,
    now,
    timeZone: userTz,
    dayZone: userTz,
  });

  const bpCompliancePairs: Array<{
    date: Date;
    systolic: number;
    compliancePct: number;
  }> = [];
  for (const [key, meanSys] of dailySysMean.entries()) {
    const continuity = dailyCompliance.get(key);
    if (continuity === undefined) continue;
    const compliancePct = continuity * 100;
    bpCompliancePairs.push({
      date: dateFromDayKey(key),
      systolic: meanSys,
      compliancePct,
    });
  }
  const bpCompliance = correlateBpCompliance({ daily: bpCompliancePairs }, t);

  // ── Hypothesis 2: Mood × resting pulse ──────────────────────
  const dailyMood = new Map<string, number[]>();
  for (const row of moodRows) {
    const key = userDayKey(row.moodLoggedAt, userTz);
    const list = dailyMood.get(key) ?? [];
    list.push(row.score);
    dailyMood.set(key, list);
  }
  const moodPulsePairs: Array<{
    date: Date;
    mood: number;
    restingPulse: number;
  }> = [];
  for (const [key, moodScores] of dailyMood.entries()) {
    const restingPulse = dailyRestingPulse.get(key);
    if (restingPulse === undefined) continue;
    const meanMood = moodScores.reduce((s, v) => s + v, 0) / moodScores.length;
    moodPulsePairs.push({
      date: dateFromDayKey(key),
      mood: meanMood,
      restingPulse,
    });
  }
  const moodPulse = correlateMoodPulse({ daily: moodPulsePairs }, t);

  // ── Hypothesis 3: Weight × weekday ──────────────────────────
  const weightWeekdayPairs: Array<{ weekday: number; weight: number }> = [];
  for (const row of weightRows) {
    const isoWeekday = isoWeekdayInTz(row.measuredAt, userTz);
    weightWeekdayPairs.push({ weekday: isoWeekday - 1, weight: row.value });
  }
  const weightWeekday = correlateWeightWeekday(
    { daily: weightWeekdayPairs },
    t,
    input.locale ?? defaultLocale,
    input.unitSystem,
  );

  annotate({
    meta: {
      correlations: {
        bpCompliance: bpCompliance.status,
        moodPulse: moodPulse.status,
        weightWeekday: weightWeekday.status,
        path: measurementsOnRollups ? "rollup" : "live",
        window_days: CORRELATION_WINDOW_DAYS,
        degraded: false,
        // v1.4.38 — surfaces the cross-tz guard decision so ops
        // logs can distinguish "user is Berlin, rollup path eligible"
        // from "user is Honolulu, forced to live regardless of coverage".
        tz_guard: userNearUtc ? "near-utc" : "non-utc-live-fallback",
      },
    },
  });

  return {
    bpCompliance,
    moodPulse,
    weightWeekday,
    degraded: false,
    windowDays: CORRELATION_WINDOW_DAYS,
    path: measurementsOnRollups ? "rollup" : "live",
  };
}

async function fetchSeriesChunked(
  userId: string,
  type: "BLOOD_PRESSURE_SYS" | "WEIGHT" | "RESTING_HEART_RATE",
  since: Date,
): Promise<ChunkedRow[]> {
  const out: ChunkedRow[] = [];
  let cursorId: string | undefined;
  for (let page = 0; page < 1000; page++) {
    // dense-take: a page of a cursor walk over sparse types (a cuff, a scale, one resting row a day) that reads to the end.
    const chunk = await prisma.measurement.findMany({
      where: { userId, type, measuredAt: { gte: since }, deletedAt: null },
      orderBy: [{ measuredAt: "asc" }, { id: "asc" }],
      select: { id: true, measuredAt: true, value: true },
      take: CHUNK,
      ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
    });
    if (chunk.length === 0) break;
    for (const row of chunk) {
      out.push({ measuredAt: row.measuredAt, value: row.value });
    }
    if (chunk.length < CHUNK) break;
    cursorId = chunk[chunk.length - 1].id;
  }
  return out;
}

function dateFromDayKey(key: string): Date {
  return dayKeyAsUtcMidnight(key);
}

function isoWeekdayInTz(d: Date, timeZone: string): number {
  // `wallClockInTz` returns 0=Sun..6=Sat; remap to ISO 1=Mon..7=Sun.
  const weekday = wallClockInTz(d, timeZone).weekday;
  return weekday === 0 ? 7 : weekday;
}
