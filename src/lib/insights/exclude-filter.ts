/**
 * The briefing's features without what the person keeps from models.
 *
 * The briefing reads the same selection as the Coach ("What the Coach
 * sees", mirrored onto `insightsExcludeMetrics`), and applies it through the
 * one model-bound rule (`model-exclusions.ts`) over every field: the
 * per-metric blocks, the historical comparison, the signals of the day, the
 * correlations, the seasonal contrast and the bucketed series of the raw
 * mode. Before, each token dropped one top-level key and the same values
 * left through the other fields.
 *
 * `context` stays, because it carries the counts the model needs for
 * coverage; with `anthropometrics` excluded its profile fields are null.
 */
import {
  modelExclusionsFor,
  withoutExcludedData,
} from "@/lib/ai/model-exclusions";
import type { AggregatedFeatures, RawFeatures } from "./features";

// `bpTargets` with them: its age default names an age group.
const PROFILE_KEYS = ["heightCm", "ageYears", "gender", "bpTargets"] as const;

/**
 * The optional blocks an oversized payload sheds before its last try: a size
 * measure, not a privacy one, so it drops whole top-level blocks and leaves
 * the rest as it was.
 */
const SIZE_SHED_KEYS = ["medications", "sleep", "activity"] as const;

export function withoutBlocksForSize<
  T extends AggregatedFeatures | RawFeatures,
>(features: T): T {
  const next = { ...features } as Record<string, unknown>;
  for (const key of SIZE_SHED_KEYS) delete next[key];
  next.context = {
    ...features.context,
    heightCm: null,
    ageYears: null,
    gender: null,
  };
  return next as T;
}

/**
 * A copy of `features` without the excluded data. Idempotent; the input is
 * not mutated.
 */
export function applyInsightsExcludeFilter<
  T extends AggregatedFeatures | RawFeatures,
>(features: T, excludeMetrics: ReadonlyArray<string>): T {
  if (excludeMetrics.length === 0) return features;
  const { value } = withoutExcludedData(
    features,
    modelExclusionsFor(excludeMetrics),
  );
  const next = (value ?? {}) as Record<string, unknown>;
  const context = { ...((next.context as object | undefined) ?? {}) } as Record<
    string,
    unknown
  >;
  for (const key of PROFILE_KEYS) {
    if (!(key in context)) context[key] = null;
  }
  return { ...next, context } as unknown as T;
}

/**
 * The blocks both briefing paths add to the features, under the same rule:
 * the comparison and the derived signals lose the excluded rows, and the
 * GLP-1 plateau, a fixed sentence about weight and dose, leaves only whole.
 */
export function briefingBlocksWithoutExcluded<C, P, D>(
  blocks: { comparison: C | null; plateau: P | null; derived: D | null },
  excludeMetrics: ReadonlyArray<string>,
): { comparison: C | null; plateau: P | null; derived: D | null } {
  if (excludeMetrics.length === 0) return blocks;
  const ex = modelExclusionsFor(excludeMetrics);
  const plateau = withoutExcludedData(blocks.plateau, ex);
  const derived = withoutExcludedData(blocks.derived, ex).value ?? null;
  const signals = (derived as { signals?: unknown[] } | null)?.signals;
  return {
    comparison: withoutExcludedData(blocks.comparison, ex).value ?? null,
    plateau: plateau.dropped === 0 ? blocks.plateau : null,
    derived: Array.isArray(signals) && signals.length === 0 ? null : derived,
  };
}
