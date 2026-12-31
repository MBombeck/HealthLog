/**
 * One score's page payload for one day (`ScoreDetail`), read server-side so
 * both clients draw the same page from it.
 *
 * The bars are the score's history as its own chart and the day view read
 * it (`readScoreHistory`; the stored stress and strain rows by their day), so
 * a bar, the ring above it and the day's tile never disagree: the ring shows
 * the picked day's bar. The parts beside it are the day's own:
 *
 *   - Readiness: the live blend's parts when the day is the fresh blend's
 *     day, otherwise the blend of that day's readings recomputed with
 *     nothing read after the day's end. The nightly job keeps no breakdown,
 *     so this is the one way to show a past day's parts; the score shown
 *     stays the stored one.
 *   - Sleep score: the parts of the night the headline describes, or of the
 *     picked night, scored with nothing read after its wake day.
 *   - Health score: today's pillars from the report the headline shows; a
 *     past day's pillar scores from its stored record, which keeps no
 *     readings, so a past pillar has no `observed`.
 *   - Stress and strain have no parts.
 *
 * Server-only.
 */
import { prisma } from "@/lib/db";
import { bandForScoreKind } from "@/lib/analytics/score/shared";
import { shownHealthScoreReport } from "@/lib/analytics/score/derived";
import { resolveModuleMap } from "@/lib/modules/gate";
import type { ScorePillarId } from "@/lib/analytics/score/types";
import { convertGlucose, resolveGlucoseUnit } from "@/lib/glucose";
import type { Derived } from "@/lib/insights/derived/types";
import type { BaselineProfile } from "@/lib/insights/derived/baseline";
import {
  computeReadiness,
  READINESS_WEIGHTS,
  readinessPartsFor,
  type ReadinessBlendKey,
  type ReadinessComponent,
  type ReadinessComponentKey,
  type ReadinessValue,
} from "@/lib/insights/derived/readiness";
import {
  computeSleepScore,
  type SleepScoreValue,
  type SleepSubScore,
} from "@/lib/insights/derived/sleep-score";
import type { WellnessScoreValue } from "@/lib/insights/derived/wellness-scores";
import { readScoreHistory } from "@/lib/insights/score-history";
import { shownScoreFor } from "@/lib/insights/score-history-shown";
import { pageHref } from "@/lib/links/hrefs";
import { WORKOUTS_HREF } from "@/lib/links/pages";
import { measurementTypeHref, metricHref } from "@/lib/links/metric-hrefs";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";

import { SCORE_DETAIL_KIND, scoreMethod } from "./method";
import {
  SCORE_DETAIL_WINDOW_DAYS,
  type ScoreDetail,
  type ScoreDetailBand,
  type ScoreDetailComponent,
  type ScoreDetailDay,
  type ScoreDetailId,
} from "./types";

/** Where a readiness part's readings live (level 2). */
const READINESS_ROUTES: Record<ReadinessComponentKey, string | null> = {
  rhr: measurementTypeHref("RESTING_HEART_RATE"),
  hrv: measurementTypeHref("HEART_RATE_VARIABILITY"),
  sleep: metricHref("sleep-score"),
  respiratory: measurementTypeHref("RESPIRATORY_RATE"),
  mood: metricHref("mood"),
  load: WORKOUTS_HREF,
  sleepDebt: metricHref("sleep"),
  temperature: measurementTypeHref("WRIST_TEMPERATURE"),
  spo2: measurementTypeHref("OXYGEN_SATURATION"),
};

/** Whether a readiness part is weighted in the blend (a damper is not). */
function blended(key: ReadinessComponentKey): boolean {
  return Object.hasOwn(READINESS_WEIGHTS, key);
}

/** Every sleep part is read from the night's stages. */
const SLEEP_ROUTE = metricHref("sleep");

/** Where a health score pillar's readings live (level 2). */
const PILLAR_ROUTES: Record<ScorePillarId, string | null> = {
  BLOOD_PRESSURE: metricHref("BLOOD_PRESSURE"),
  GLYCAEMIA: metricHref("glucose"),
  ACTIVITY: metricHref("steps"),
  SLEEP: metricHref("sleep"),
  ADIPOSITY: metricHref("WAIST_CIRCUMFERENCE"),
  WELLBEING: pageHref("mentalWellbeing"),
  LIPIDS: pageHref("labs"),
};

/** The pillars whose reading one number with a unit says; the rest keep their label. */
const PILLARS_WITHOUT_LABEL: ReadonlySet<ScorePillarId> = new Set([
  "GLYCAEMIA",
  "ACTIVITY",
  "SLEEP",
  "ADIPOSITY",
]);

export interface ReadScoreDetailArgs {
  userId: string;
  metric: ScoreDetailId;
  /** The picked day, already checked to lie in the window; null for the newest. */
  day: string | null;
  /** The score as the route serves it now. */
  derived: Derived<unknown>;
  now: Date;
  tz: string;
  profile: () => Promise<BaselineProfile>;
}

/** The first and last day a page may pick, for the reader's today. */
export function scoreDetailWindow(
  now: Date,
  tz: string,
): { from: string; today: string } {
  const today = userDayKey(now, tz);
  return {
    from: shiftDateKey(today, -(SCORE_DETAIL_WINDOW_DAYS - 1)),
    today,
  };
}

/** The last instant of a local day, never past `now`. */
function dayEnd(day: string, tz: string, now: Date): Date {
  const next = startOfLocalDayKey(shiftDateKey(day, 1), tz).getTime();
  return new Date(Math.min(next - 1, now.getTime()));
}

async function historyDays(
  args: ReadScoreDetailArgs,
): Promise<ScoreDetailDay[]> {
  const history = await readScoreHistory({
    userId: args.userId,
    score: args.metric,
    days: SCORE_DETAIL_WINDOW_DAYS,
    now: args.now,
    tz: args.tz,
    profile: args.profile,
    priorityJson: () => loadUserSourcePriority(args.userId),
    shown: shownScoreFor(args.metric, args.userId, args.tz),
  });
  return history.points.map((p) => ({ day: p.day, value: p.value }));
}

/** Present parts, heaviest first (the order the engine lists them breaks ties). */
function byWeight(parts: ScoreDetailComponent[]): ScoreDetailComponent[] {
  return parts
    .map((part, index) => ({ part, index }))
    .sort(
      (a, b) =>
        (b.part.weight ?? 0) - (a.part.weight ?? 0) || a.index - b.index,
    )
    .map(({ part }) => part);
}

async function readinessParts(
  args: ReadScoreDetailArgs,
  day: string,
): Promise<{
  parts: ReadinessComponent[];
  asked: ReadinessBlendKey[];
  /** The score these parts add up to; null when the day has none. */
  score: number | null;
}> {
  const live =
    args.derived.status === "ok"
      ? (args.derived.value as ReadinessValue)
      : null;
  let parts: ReadinessComponent[] = [];
  let score: number | null = null;
  if (live && live.fresh && live.asOfDay === day) {
    parts = live.components;
    score = live.score;
  } else {
    const past = await computeReadiness(args.userId, await args.profile(), {
      now: dayEnd(day, args.tz, args.now),
      tz: args.tz,
      untilNow: true,
    });
    if (past.status === "ok") {
      parts = past.value.components;
      if (past.value.fresh) score = Math.round(past.value.score);
    }
  }
  // The parts of switched-off modules are in no blend and in no count.
  const asked = readinessPartsFor(await resolveModuleMap(args.userId));
  return { parts, asked, score };
}

async function sleepParts(
  args: ReadScoreDetailArgs,
  day: string,
): Promise<SleepSubScore[]> {
  const live =
    args.derived.status === "ok"
      ? (args.derived.value as SleepScoreValue)
      : null;
  if (live && live.night === day) return live.subScores;
  const end = dayEnd(day, args.tz, args.now);
  const past = await computeSleepScore(args.userId, await args.profile(), {
    now: end,
    until: new Date(end.getTime() + 1),
    tz: args.tz,
  });
  return past.status === "ok" && past.value.night === day
    ? past.value.subScores
    : [];
}

export async function readScoreDetail(
  args: ReadScoreDetailArgs,
): Promise<ScoreDetail> {
  const { today } = scoreDetailWindow(args.now, args.tz);
  const days = await historyDays(args);
  const day = args.day ?? days.at(-1)?.day ?? today;
  const point = days.find((d) => d.day === day) ?? null;
  const kind = SCORE_DETAIL_KIND[args.metric];
  let score = point?.value ?? null;

  let components: ScoreDetailComponent[] = [];
  let withheld: string[] = [];
  let coverage = { present: score === null ? 0 : 1, required: 1 };
  let method = scoreMethod(args.metric);
  let deviceScore = false;

  switch (args.metric) {
    case "READINESS": {
      const { parts, asked, score: computed } = await readinessParts(args, day);
      // One computation for the ring, its parts and the day in the chart. The
      // stored row can trail a sync by a few minutes.
      if (computed !== null && point) {
        point.value = computed;
        score = computed;
      }
      method = scoreMethod("READINESS", { readinessParts: asked });
      const present = parts.filter((c) => c.value !== null);
      components = present.map((c) => ({
        key: c.key,
        value: c.value,
        // A damper takes points off and carries no weight in the blend.
        weight: blended(c.key) ? c.weight : null,
        observed: c.observed ? { ...c.observed, label: null } : null,
        usual: c.usual ?? null,
        valuesRoute: c.measure
          ? measurementTypeHref(c.measure)
          : READINESS_ROUTES[c.key],
      }));
      coverage = {
        present: present.filter((c) => blended(c.key)).length,
        required: asked.length,
      };
      break;
    }
    case "SLEEP_SCORE": {
      const parts = await sleepParts(args, day);
      const present = parts.filter((s) => s.value !== null);
      components = present.map((s) => ({
        key: s.key,
        value: s.value,
        weight: s.weight,
        observed: s.observed ? { ...s.observed, label: null } : null,
        usual: s.usual ?? null,
        valuesRoute: SLEEP_ROUTE,
      }));
      coverage = { present: present.length, required: parts.length || 5 };
      break;
    }
    case "HEALTH_SCORE": {
      const health = await healthParts(args, day);
      components = health.components;
      withheld = health.withheld;
      coverage = health.coverage;
      method = scoreMethod("HEALTH_SCORE", {
        healthWeights: health.weights,
        healthWindows: health.windows,
      });
      break;
    }
    case "STRESS_SCORE":
    case "STRAIN_SCORE": {
      const value =
        args.derived.status === "ok"
          ? (args.derived.value as WellnessScoreValue)
          : null;
      const origin = value?.origin ?? "estimate";
      method = scoreMethod(args.metric, { origin });
      deviceScore = origin === "device";
      break;
    }
  }

  // The ring takes the number's band, as the score tiles draw it; the health
  // score's weakest pillar stands in the parts, and a device's number has none.
  const band: ScoreDetailBand | null =
    score === null || deviceScore ? null : bandForScoreKind(kind, score);
  const mean30 =
    days.length > 0
      ? Math.round(days.reduce((sum, d) => sum + d.value, 0) / days.length)
      : null;
  return {
    metric: args.metric,
    day,
    today,
    score,
    band,
    coverage,
    comparison: { mean30 },
    withheld,
    components: byWeight(components),
    days,
    method,
  };
}

async function healthParts(
  args: ReadScoreDetailArgs,
  day: string,
): Promise<{
  components: ScoreDetailComponent[];
  coverage: { present: number; required: number };
  weights: { id: ScorePillarId; weight: number }[];
  windows: Map<string, number>;
  withheld: string[];
}> {
  const [report, user] = await Promise.all([
    shownHealthScoreReport(args.userId),
    prisma.user.findUnique({
      where: { id: args.userId },
      select: { glucoseUnit: true },
    }),
  ]);
  const composite =
    report.composite.status === "ok" ? report.composite.value : null;
  const weights = composite?.weights ?? [];
  const weightOf = new Map(weights.map((w) => [w.id, w.weight]));
  const windows = new Map<string, number>();
  for (const pillar of report.pillars) {
    windows.set(pillar.id, pillar.result.provenance.windowDays);
  }

  const today = userDayKey(args.now, args.tz);
  if (day === today && composite) {
    const glucoseUnit = resolveGlucoseUnit(user?.glucoseUnit);
    const counted = report.pillars.filter(
      (p) => composite.composition.includes(p.id) && p.result.status === "ok",
    );
    const components = counted.map((pillar): ScoreDetailComponent => {
      const value = pillar.result.status === "ok" ? pillar.result.value : null;
      const observed = value?.observed ?? null;
      const fasting = pillar.id === "GLYCAEMIA" && observed?.unit === "mg/dL";
      return {
        key: pillar.id,
        value: value ? Math.round(value.score) : null,
        weight: weightOf.get(pillar.id) ?? null,
        observed: observed
          ? {
              value: fasting
                ? convertGlucose(observed.value, glucoseUnit)
                : observed.value,
              unit: fasting ? glucoseUnit : observed.unit,
              asOf: observed.asOf,
              label: PILLARS_WITHOUT_LABEL.has(pillar.id)
                ? null
                : observed.label,
            }
          : null,
        usual: null,
        valuesRoute: PILLAR_ROUTES[pillar.id],
      };
    });
    return {
      components,
      coverage: {
        present: components.length,
        required: composite.composition.length,
      },
      weights,
      windows,
      withheld: report.pillars
        .filter(
          (p) =>
            p.result.status === "insufficient" &&
            p.result.reason === "crisis_signposting",
        )
        .map((p) => p.id),
    };
  }

  const record = await prisma.healthScoreRecord.findFirst({
    where: { userId: args.userId, dayKey: day },
    orderBy: { id: "desc" },
    select: { composition: true, pillarScores: true },
  });
  if (!record) {
    return {
      components: [],
      coverage: { present: 0, required: weights.length },
      weights,
      windows,
      withheld: [],
    };
  }
  const scores = (record.pillarScores ?? {}) as Record<string, unknown>;
  const components: ScoreDetailComponent[] = [];
  for (const id of record.composition) {
    const raw = scores[id];
    if (typeof raw !== "number" || !Number.isFinite(raw)) continue;
    components.push({
      key: id,
      value: Math.round(raw),
      weight: null,
      observed: null,
      usual: null,
      valuesRoute: PILLAR_ROUTES[id as ScorePillarId] ?? null,
    });
  }
  return {
    components,
    coverage: {
      present: components.length,
      required: record.composition.length,
    },
    weights,
    windows,
    withheld: [],
  };
}
