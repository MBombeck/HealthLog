/**
 * v1.13.2 — per-derived-SCORE assessment text ("why is this score what it is").
 *
 * iOS asks for a short "Einschätzung" on each derived-score detail sheet
 * (READINESS, SLEEP_SCORE, RECOVERY_SCORE, STRAIN_SCORE, STRESS_SCORE)
 * explaining WHY the score sits where it does, referencing the score's
 * own contributors. The contract (LOCKED with iOS) is an additive,
 * non-breaking field on `GET /api/insights/derived`:
 *
 *   assessment: { text, source, updatedAt } | null
 *
 * null whenever the metric `status !== "ok"`; otherwise always a non-empty
 * `text` (so a provider-less account and the demo always get one). The
 * shape follows the v1.12.12 deterministic-narrative model: a deterministic
 * fallback composed from the SAME structured signal the model would read —
 * never empty — PLUS warmer AI prose when a provider is configured + warm.
 *
 * `source` is `"deterministic"` for the template text, or the provider type
 * (`"openai"`, `"anthropic"`, …) when a cached AI assessment is served.
 *
 * Pure prose lives here; the AI-warm read + enqueue is a thin layer over the
 * existing status cache (the same `auditLog` row pattern the per-metric cards
 * use), keyed `insights.derived-score:<ID>-status.<locale>`.
 *
 * Every sentence is in the bundles (`serverText.scoreAssessment`), and the
 * score and its parts are named as the score's own page names them, so the
 * text reads in the reader's language and calls each thing what the page does.
 */
import { resolveIntlLocale } from "@/lib/format-locale";
import type { Locale } from "@/lib/i18n/config";
import {
  getServerTranslator,
  type ServerTranslator,
} from "@/lib/i18n/server-translator";
import { metricName } from "@/lib/measurements/type-label-keys";
import {
  buildMetricSignal,
  type MetricSignal,
} from "@/lib/insights/metric-signal";
import { SCORE_GREEN_FLOOR } from "@/lib/analytics/score/shared";
import { standsForNow } from "@/lib/scores/shown";
import type { GradedSeries } from "@/lib/insights/graded-series";
import type { ReadinessValue } from "./readiness";
import { countsAgainst } from "./readiness-parts";
import type { SleepScoreValue } from "./sleep-score";
import type { WellnessScoreValue } from "./wellness-scores";
import type { Derived } from "./types";
import type { DerivedMetricId } from "./registry";

/** The additive per-score assessment field on the derived response. */
export interface DerivedAssessment {
  /** Non-empty short explanation of why the score is what it is. */
  text: string;
  /** "deterministic" for the template, or the provider type for AI prose. */
  source: string;
  /** ISO timestamp the text was produced / last warmed. */
  updatedAt: string;
}

/**
 * The derived-score ids that carry a per-score assessment. These are the
 * five iOS requests; the assessment is keyed to the SAME id the caller
 * passed (so READINESS → assessment on READINESS, etc.). Any other derived
 * id returns no assessment (the field stays null / absent).
 */
export const ASSESSABLE_DERIVED_SCORES: ReadonlySet<DerivedMetricId> = new Set([
  "READINESS",
  "SLEEP_SCORE",
  "RECOVERY_SCORE",
  "STRAIN_SCORE",
  "STRESS_SCORE",
]);

/** `true` when the id is one iOS requests a per-score assessment for. */
export function isAssessableDerivedScore(metric: DerivedMetricId): boolean {
  return ASSESSABLE_DERIVED_SCORES.has(metric);
}

type Band = "green" | "yellow" | "red";
type Translate = ServerTranslator["t"];

/**
 * How the band reads. Stress and strain are banded on `100 - score` (a heavy
 * day is red), so their phrase names the load: a red stress is "high", never
 * "on the low side".
 */
function bandPhrase(band: Band, metric: DerivedMetricId, t: Translate): string {
  const scale =
    metric === "STRESS_SCORE" || metric === "STRAIN_SCORE"
      ? "load"
      : "standing";
  return t(`serverText.scoreAssessment.${scale}.${band}`);
}

// ── signal builders per score ─────────────────────────────────────────────

/**
 * Build a one-day graded series from a single score value so a derived
 * score (which carries no raw bucket series) can flow through the SAME
 * `buildMetricSignal` contract every other surface uses. The recent slice
 * holds today's score; an optional trend baseline (score − trendDelta)
 * becomes a one-point monthly slice so the signal carries a signed delta.
 */
function singlePointGraded(
  score: number,
  baseline: number | null,
): GradedSeries {
  return {
    recent: [{ date: "today", min: score, max: score, mean: score, n: 1 }],
    weekly: [],
    monthly:
      baseline !== null
        ? [
            {
              month: "baseline",
              min: baseline,
              max: baseline,
              mean: baseline,
              n: 1,
            },
          ]
        : [],
    yearly: [],
  };
}

/** Map a derived OK value for one assessable score to its `MetricSignal`. */
export function buildScoreSignal(
  metric: DerivedMetricId,
  value: unknown,
  locale: Locale,
): MetricSignal | null {
  const label = metricName(metric, getServerTranslator(locale).t).full;
  if (metric === "READINESS") {
    const v = value as ReadinessValue;
    const signal = buildMetricSignal({
      metric: label,
      direction: "higher-better",
      graded: singlePointGraded(v.score, null),
    });
    if (!signal) return null;
    // A damper only takes points off: one that takes none did nothing. A value
    // within its usual range holds nothing back; it may carry a good score.
    const favourableFrom = v.band === "green" ? SCORE_GREEN_FLOOR : 100;
    signal.contributors = v.components
      .filter((c) => c.weight > 0 || c.value !== 100)
      .filter(
        (c) =>
          c.value === null || c.value >= favourableFrom || countsAgainst(c),
      )
      .map((c) => ({ key: c.key, value: c.value, weight: c.weight }));
    return signal;
  }
  if (metric === "SLEEP_SCORE") {
    const v = value as SleepScoreValue;
    const signal = buildMetricSignal({
      metric: label,
      direction: "higher-better",
      graded: singlePointGraded(v.score, null),
    });
    if (!signal) return null;
    signal.contributors = v.subScores.map((s) => ({
      key: s.key,
      value: s.value,
      weight: s.weight,
    }));
    return signal;
  }
  // RECOVERY / STRESS / STRAIN — a persisted composite with a trend delta but
  // no component breakdown. The trend baseline (score − trendDelta) gives a
  // signed delta; direction follows the metric (recovery higher-better,
  // stress/strain lower-better).
  const v = value as WellnessScoreValue;
  const baseline = v.trendDelta !== null ? v.score - v.trendDelta : null;
  const direction =
    metric === "RECOVERY_SCORE" ? "higher-better" : "lower-better";
  return buildMetricSignal({
    metric: label,
    direction,
    graded: singlePointGraded(v.score, baseline),
  });
}

// ── deterministic prose ────────────────────────────────────────────────────

/** Rank present contributors by how far they sit from a full 100 (impact). */
function rankContributors(
  signal: MetricSignal,
): { key: string; value: number; weight: number }[] {
  return (signal.contributors ?? [])
    .filter(
      (c): c is { key: string; value: number; weight: number } =>
        c.value !== null,
    )
    .map((c) => ({ key: c.key, value: c.value, weight: c.weight }))
    .sort((a, b) => a.value - b.value);
}

/** A part of the score, named as the score's page names it. */
function contributorLabel(
  metric: DerivedMetricId,
  key: string,
  t: Translate,
): string {
  const parts = metric === "SLEEP_SCORE" ? "sub" : "component";
  return t(`insights.derived.composite.${metric}.${parts}.${key}`);
}

/**
 * v1.21.0 (coach C1 MEDIUM-2) — the contributors a person can actually move,
 * which close the text with one next step. Physiology-only contributors (rhr,
 * hrv, respiratory) have none, so the assessment affirms and watches rather
 * than manufacturing a step, matching the `base-system.ts` rule.
 */
const ADDRESSABLE_CONTRIBUTORS: ReadonlySet<string> = new Set([
  "sleep",
  "sufficiency",
  "consistency",
  "timing",
  "mood",
]);

/**
 * Compose the deterministic per-score assessment from the score's signal +
 * its contributors. Always returns a non-empty, factual, non-causal text.
 * Leads with the score + standing, then names the 1–2 lowest contributors
 * (the ones holding the score back) or the trend for the contributor-less
 * scores.
 */
export function buildDeterministicScoreAssessment(
  metric: DerivedMetricId,
  signal: MetricSignal,
  band: Band,
  locale: Locale,
): string {
  const { t } = getServerTranslator(locale);
  const say = (key: string, params?: Record<string, string | number>) =>
    t(`serverText.scoreAssessment.${key}`, params);

  // v1.28.40 — verdict-first: what the band means for today opens the text,
  // before the score. A closed table without a number, so it can neither
  // invent a verdict nor carry a figure the grounding gate would flag.
  const sentences = [
    say(`today.${metric}.${band}`),
    say("lead", {
      name: metricName(metric, t).full,
      score: Math.round(signal.current),
      standing: bandPhrase(band, metric, t),
    }),
  ];

  const ranked = rankContributors(signal);
  if (ranked.length > 0) {
    // Name the 1–2 weakest contributors (driving the score down) when the
    // score is not maxed; affirm the strongest when it is high.
    if (band === "green") {
      // Only a weighted part can carry a score; a damper never adds to it.
      const top = ranked.filter((c) => c.weight > 0).at(-1);
      if (top) {
        sentences.push(
          say("carriedBy", { part: contributorLabel(metric, top.key, t) }),
        );
      }
    } else {
      sentences.push(
        say("heldBackBy", {
          parts: new Intl.ListFormat(resolveIntlLocale(locale)).format(
            ranked.slice(0, 2).map((c) => contributorLabel(metric, c.key, t)),
          ),
        }),
      );
      // One next step from the weakest contributor, when it has one.
      if (ADDRESSABLE_CONTRIBUTORS.has(ranked[0].key)) {
        sentences.push(say(`step.${ranked[0].key}`));
      }
    }
  } else if (!signal.contributors) {
    // No contributor breakdown (recovery/stress/strain): use the trend. The
    // word carries the direction, so the number carries no sign.
    const points = Math.round(signal.delta ?? 0);
    sentences.push(
      points === 0
        ? say("usual")
        : say(points > 0 ? "higher" : "lower", { points: Math.abs(points) }),
    );
  }

  return sentences.join(" ");
}

/**
 * Resolve the assessment field for a derived metric result. Returns null
 * when the metric is not assessable or its status is not `ok` (the locked
 * contract: assessment is null unless status === "ok"). Otherwise always a
 * non-empty deterministic text; a warmer AI text overrides it when one has
 * been cached (see `derived-assessment-ai.ts`).
 */
export function resolveDeterministicAssessment(
  metric: DerivedMetricId,
  derived: Derived<unknown>,
  locale: Locale,
  now: Date,
): DerivedAssessment | null {
  if (!isAssessableDerivedScore(metric)) return null;
  if (derived.status !== "ok") return null;
  // A score that does not stand for now is not a statement about today: no
  // sentence for it (`fresh` on every assessable score's value).
  if (!standsForNow((derived.value ?? {}) as { fresh?: unknown })) {
    return null;
  }

  const signal = buildScoreSignal(metric, derived.value, locale);
  if (!signal) return null;

  const band = readBand(derived.value);
  const text = buildDeterministicScoreAssessment(metric, signal, band, locale);
  return {
    text,
    source: "deterministic",
    updatedAt: now.toISOString(),
  };
}

/** Read the band off any assessable score value (all carry `band`). */
function readBand(value: unknown): Band {
  const b = (value as { band?: unknown }).band;
  return b === "green" || b === "yellow" || b === "red" ? b : "yellow";
}
