/**
 * Sleep blocks for the Coach snapshot.
 *
 * Two sections, both gated on the `sleep` source:
 *   - the v1.7.0 per-night timeline (with optional per-stage enrichment),
 *     reconstructed through the shared sleep-night helper so the Coach
 *     narrates the same nightly numbers every other sleep surface shows;
 *   - the v1.17.0 sleep-rhythm summary (sleep-debt + chronotype), built
 *     from the SAME assembler the dashboard route uses over the rhythm's
 *     own fixed trailing-42-day rows.
 *
 * The timeline also carries the person's own rating of each night
 * (`ownRating`, 1 very poor to 5 very good, `src/lib/sleep/rating.ts`) and a
 * `ownRating` summary beside it: the mean and count over 7 and 30 nights and,
 * per level, the nights rated so and their mean measured time asleep. Felt and
 * measured are labelled apart; the rating feeds no score.
 *
 * Split out of `snapshot.ts`; the builder passes the rows it already
 * read plus the shared accumulators, so the emitted shape and ordering
 * are unchanged.
 */
import type { IsoWeekday } from "@/lib/week-start";
import type { FreeWeekdaysSpan } from "@/lib/profile/life-derived";
import {
  reconstructSleepNights,
  type SleepStageRow,
} from "@/lib/analytics/sleep-night";
import {
  reconstructNights,
  sleepNeedMinutes,
} from "@/lib/insights/derived/sleep-score";
import {
  computeSleepRhythmFromNights,
  type SleepRhythmDto,
} from "@/lib/insights/derived/sleep-rhythm";
import type { NativeSleepDebt } from "@/lib/insights/derived/native-sleep-debt";
import type { ReferenceMetric } from "@/lib/reference-ranges";
import { bucketWeekly, tzWeekday } from "../snapshot-series";
import type { RegisterBlock } from "../series-condense";
import type { CoachProvenance, CoachScopeSource } from "../types";
import type { CoachProvenanceMetric } from "../provenance-metric";
import { sleepRatingDay } from "@/lib/sleep/rating-levels";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";

/** One of the person's own night ratings, as the snapshot reads it. */
export interface SleepRatingRow {
  value: number;
  externalId: string | null;
  source: string;
}

/** The felt side of the sleep block, labelled apart from the measured one. */
export function summariseOwnRatings(
  ratings: ReadonlyMap<string, number>,
  asleepByNight: ReadonlyMap<string, number>,
  todayKey: string,
): Record<string, unknown> | null {
  if (ratings.size === 0) return null;
  const window = (days: number) => {
    const from = shiftDateKey(todayKey, -(days - 1));
    const values = [...ratings]
      .filter(([night]) => night >= from && night <= todayKey)
      .map(([, v]) => v);
    return {
      nights: values.length,
      mean:
        values.length > 0
          ? Math.round(
              (values.reduce((a, b) => a + b, 0) / values.length) * 10,
            ) / 10
          : null,
    };
  };
  const byLevel = [5, 4, 3, 2, 1]
    .map((level) => {
      const asleep = [...ratings]
        .filter(([, v]) => v === level)
        .map(([night]) => asleepByNight.get(night))
        .filter((m): m is number => typeof m === "number");
      const rated = [...ratings.values()].filter((v) => v === level).length;
      return {
        rating: level,
        nights: rated,
        meanMeasuredAsleepMinutes:
          asleep.length > 0
            ? Math.round(asleep.reduce((a, b) => a + b, 0) / asleep.length)
            : null,
      };
    })
    .filter((row) => row.nights > 0);
  return {
    scale:
      "The person's own rating of the night (Consensus Sleep Diary quality item): 1 very poor, 2 poor, 3 fair, 4 good, 5 very good. Felt, not measured; part of no score.",
    last7: window(7),
    last30: window(30),
    byLevel,
  };
}

interface SleepTimelineBlockContext {
  sleepRows: SleepStageRow[];
  /** The person's own night ratings over the same window. */
  ratingRows?: readonly SleepRatingRow[];
  now?: Date;
  sourcePriorityJson: unknown;
  userTz: string;
  /** First day of the week (`loadUserWeekStart`). */
  weekStart: IsoWeekday;
  recentCutoff: Date;
  snapshot: Record<string, unknown>;
  metrics: Set<CoachProvenanceMetric>;
  counts: NonNullable<CoachProvenance["counts"]>;
  registerBlock: RegisterBlock;
  groundingValues: Map<ReferenceMetric, number>;
}

/**
 * ── v1.7.0 sleep block (with optional per-stage enrichment) ───────
 *
 * Sleep needs the `sleepStage` column so the Coach can narrate REM /
 * core / deep / awake minutes per night instead of a flat duration.
 * The shared `byType("SLEEP_DURATION")` rows already cover the
 * duration timeline, but they drop the stage label — so the sleep
 * branch builds its own block. Per-night stage minutes come from a
 * dedicated read of the SLEEP_DURATION rows that carry a non-null
 * stage; the duration timeline is built from the same rows summed per
 * night (one night = the sum of its per-stage rows).
 */
export function buildSleepTimelineBlock(
  ctx: Readonly<SleepTimelineBlockContext>,
): void {
  const {
    sleepRows,
    sourcePriorityJson,
    userTz,
    weekStart,
    recentCutoff,
    snapshot,
    metrics,
    counts,
    registerBlock,
    groundingValues,
  } = ctx;
  const ratings = new Map<string, number>();
  for (const row of ctx.ratingRows ?? []) {
    // The rating route's rows only: MANUAL under `sleep-rating:<day>`.
    const night =
      row.source === "MANUAL" ? sleepRatingDay(row.externalId) : null;
    if (night) ratings.set(night, row.value);
  }
  // The SLEEP_DURATION rows (with the `sleepStage` column) are read in
  // parallel by the builder.
  if (sleepRows.length > 0) {
    // v1.11.5 — reconstruct per-night TIME-ASLEEP totals through the shared
    // helper so the Coach narrates the same nightly numbers every other
    // sleep surface shows: stages clustered into sessions, a dual-source
    // night collapsed to one canonical source, and the granular
    // CORE/DEEP/REM partition counted WITHOUT double-counting the bare
    // ASLEEP aggregate Apple Health writes alongside it. IN_BED + AWAKE are
    // excluded from the asleep total.
    const nights = reconstructSleepNights(
      sleepRows,
      userTz,
      sourcePriorityJson,
    ).filter((n) => n.asleepMinutes > 0);
    // Recent nights: asleep duration + stage breakdown when present.
    const recentNights = nights
      .filter((n) => n.measuredAt >= recentCutoff)
      .map((n) => {
        const row: Record<string, unknown> = {
          // The night's own key, the local day it ends on: the key the
          // sleep table under the answer and every sleep surface use. The
          // wake instant in UTC named the day before east of UTC, so the
          // prose and the table disagreed about which night it was.
          date: n.night,
          weekday: tzWeekday(n.measuredAt, userTz),
          // The night alone; a nap the same day is named apart, so the
          // model never reads the day's total as the night's.
          minutes: Math.round(n.asleepMinutes),
        };
        const own = ratings.get(n.night);
        if (own !== undefined) row.ownRating = own;
        if (n.mainSession && n.dayAsleepMinutes > n.asleepMinutes) {
          row.dayTotalWithNapsMinutes = Math.round(n.dayAsleepMinutes);
        }
        const stageEntries = Object.entries(n.stages).filter(
          ([stage]) => stage !== "IN_BED" && stage !== "AWAKE",
        );
        if (stageEntries.length > 0) {
          row.stages = Object.fromEntries(
            stageEntries.map(([k, v]) => [
              k.toLowerCase(),
              Math.round(v as number),
            ]),
          );
        }
        return row;
      })
      .sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const olderNights = nights
      .filter((n) => n.measuredAt < recentCutoff)
      .map((n) => ({ measuredAt: n.measuredAt, value: n.asleepMinutes }));
    const ownRating = summariseOwnRatings(
      ratings,
      new Map(nights.map((n) => [n.night, n.asleepMinutes])),
      userDayKey(ctx.now ?? new Date(), userTz),
    );
    snapshot.sleep = {
      timeline: {
        recent: recentNights,
        weekly: bucketWeekly(olderNights, userTz, weekStart),
      },
      ...(ownRating ? { ownRating } : {}),
    };
    metrics.add("sleep");
    counts.sleep = sleepRows.length;
    registerBlock("sleep", "sleep", () => ({
      value: nights.map((n) => ({
        date: n.night,
        value: Math.round(n.asleepMinutes),
      })),
    }));
    // grounding: recent nightly asleep duration in HOURS against the
    // AASM 7–9 h band (the reference unit is hours; the snapshot stores
    // minutes). Mean over the recent nights the block already reconstructed.
    if (recentNights.length > 0) {
      const meanMin =
        recentNights.reduce(
          (s, n) => s + (typeof n.minutes === "number" ? n.minutes : 0),
          0,
        ) / recentNights.length;
      if (meanMin > 0) {
        groundingValues.set("SLEEP_DURATION", meanMin / 60);
      }
    }
    return;
  }
  // Rated nights with no measured night in the window (a person who rates
  // without a tracker): the felt side alone, still labelled as felt.
  const ownRating = summariseOwnRatings(
    ratings,
    new Map(),
    userDayKey(ctx.now ?? new Date(), userTz),
  );
  if (ownRating) {
    snapshot.sleep = { ownRating };
    metrics.add("sleep");
  }
}

interface SleepRhythmBlockContext {
  sleepRhythmRows: SleepStageRow[];
  sourcePriorityJson: unknown;
  userTz: string;
  ageYears: number | null;
  /** v1.43 — the record's dated free-weekday answers for the day type. */
  freeWeekdaySpans: readonly FreeWeekdaysSpan[];
  /** The device debt the user's `sleepDebt` ladder selects, or null. */
  nativeSleepDebt: NativeSleepDebt | null;
  snapshot: Record<string, unknown>;
  metrics: Set<CoachProvenanceMetric>;
  registerBlock: (key: string, source: CoachScopeSource) => void;
}

/**
 * ── v1.17.0 sleep-rhythm block (sleep-debt + chronotype) ──────────
 *
 * The two server-authoritative timing signals the Sleep page + the
 * dashboard summary render — the outstanding sleep-debt balance and the MCTQ
 * chronotype band + social jetlag. Built from the SAME assembler the
 * dashboard route uses (`reconstructNights` → `computeSleepRhythmFromNights`),
 * over the rhythm's OWN fixed trailing-42-day rows, so the coach quotes the
 * exact debt + band the page shows regardless of the coach's narration
 * window. ONE ENGINE: this never recomputes sleep-debt or chronotype inline —
 * the math lives in `sleep-debt.ts` / `chronotype.ts`, reached through the
 * assembler. The `needMinutes` is the SAME age-resolved need the derived
 * block + Sleep Score read (`sleepNeedMinutes(ageYears)`), and the
 * `sourcePriorityJson` is the one already loaded for the per-stage sleep
 * block. When the user's `sleepDebt` ladder selects a device's own debt
 * (`nativeSleepDebt`), the block carries that figure and its `source`, the
 * same as the page.
 *
 * LEARNING-GATE HONESTY: both signals carry a calm `partial` / `learning`
 * state below their night thresholds. The chronotype `band` is emitted ONLY
 * when the state is `ready` — a learning chronotype is surfaced as
 * "still calibrating", never asserted as a band the data can't support.
 */
export function buildSleepRhythmBlock(
  ctx: Readonly<SleepRhythmBlockContext>,
): void {
  const {
    sleepRhythmRows,
    sourcePriorityJson,
    userTz,
    ageYears,
    freeWeekdaySpans,
    snapshot,
    metrics,
    registerBlock,
  } = ctx;
  const rhythm: SleepRhythmDto = computeSleepRhythmFromNights(
    reconstructNights(sleepRhythmRows, userTz, sourcePriorityJson),
    sleepNeedMinutes(ageYears),
    ctx.nativeSleepDebt,
    freeWeekdaySpans,
  );
  const chronotypeReady = rhythm.chronotype.state === "ready";
  snapshot.sleepRhythm = {
    sleepDebt: {
      state: rhythm.sleepDebt.state,
      debtMinutes: rhythm.sleepDebt.debtMinutes,
      needMinutes: rhythm.sleepDebt.needMinutes,
      source: rhythm.sleepDebt.source,
    },
    chronotype: {
      state: rhythm.chronotype.state,
      // Only assert a band + social jetlag once the chronotype is `ready`.
      // A `learning` chronotype carries no band the data supports — the
      // model treats it as "still calibrating", never a typed assertion.
      band: chronotypeReady ? rhythm.chronotype.band : null,
      socialJetlagMinutes: chronotypeReady
        ? rhythm.chronotype.socialJetlagMinutes
        : null,
    },
  };
  metrics.add("sleep");
  registerBlock("sleepRhythm", "sleep");
}
