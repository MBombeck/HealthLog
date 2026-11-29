/**
 * The standard each HealthLog score cites, one table for the score page's
 * method rows (served) and the provenance surfaces elsewhere. Client-safe.
 */
import type { ScoreDetailId } from "./types";

/** The cited standard per score. One table, read by both clients through the wire. */
export const SCORE_STANDARDS: Record<
  ScoreDetailId,
  { name: string; url: string }
> = {
  READINESS: {
    name: "Plews et al. 2013, Sports Medicine",
    url: "https://doi.org/10.1007/s40279-013-0071-8",
  },
  SLEEP_SCORE: {
    name: "Hirshkowitz et al. 2015, Sleep Health",
    url: "https://doi.org/10.1016/j.sleh.2014.12.010",
  },
  HEALTH_SCORE: {
    name: "WHO HEARTS technical package (risk-factor set)",
    url: "https://www.who.int/publications/i/item/9789240001367",
  },
  STRESS_SCORE: {
    name: "Kim et al. 2018, Psychiatry Investig.",
    url: "https://doi.org/10.30773/pi.2017.08.17",
  },
  STRAIN_SCORE: {
    name: "Banister 1991, TRIMP model",
    url: "https://en.wikipedia.org/wiki/Training_Impulse",
  },
};
