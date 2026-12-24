import type { ScoreDetailId } from "@/lib/insights/score-detail/types";

/** The score each `/insights/scores/<slug>` page shows. */
const SLUG_TO_METRIC: Readonly<Record<string, ScoreDetailId>> = {
  sleep: "SLEEP_SCORE",
  readiness: "READINESS",
  health: "HEALTH_SCORE",
  stress: "STRESS_SCORE",
  strain: "STRAIN_SCORE",
};

/** The page's one name per score: its heading and its document title. */
export const SCORE_TITLE_KEYS: Readonly<Record<ScoreDetailId, string>> = {
  READINESS: "insights.derived.composite.READINESS.title",
  SLEEP_SCORE: "insights.derived.composite.SLEEP_SCORE.title",
  HEALTH_SCORE: "insights.healthScore.label",
  STRESS_SCORE: "insights.derived.scores.stress",
  STRAIN_SCORE: "insights.derived.scores.strain",
};

/** An unknown slug shows readiness. */
export function scoreOfSlug(slug: string): ScoreDetailId {
  return Object.hasOwn(SLUG_TO_METRIC, slug)
    ? SLUG_TO_METRIC[slug]
    : "READINESS";
}
