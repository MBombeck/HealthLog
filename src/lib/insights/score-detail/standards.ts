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

/** The reference of each input that has its own, per score, in input order. */
export const SCORE_INPUT_REFERENCES: Partial<
  Record<ScoreDetailId, Array<{ key: string; name: string; url: string }>>
> = {
  READINESS: [
    {
      key: "hrv",
      name: "Plews et al. 2012, Eur J Appl Physiol (RMSSD)",
      url: "https://doi.org/10.1007/s00421-012-2354-4",
    },
    {
      key: "load",
      name: "Gabbett 2016, Br J Sports Med",
      url: "https://doi.org/10.1136/bjsports-2015-095788",
    },
    {
      key: "sleepDebt",
      name: "Van Dongen et al. 2003, Sleep",
      url: "https://doi.org/10.1093/sleep/26.2.117",
    },
    {
      key: "temperature",
      name: "Smarr et al. 2020, Sci Rep",
      url: "https://doi.org/10.1038/s41598-020-78355-6",
    },
    {
      key: "spo2",
      name: "O'Driscoll et al. 2017, BTS oxygen guideline",
      url: "https://doi.org/10.1136/thoraxjnl-2016-209729",
    },
  ],
  STRAIN_SCORE: [
    {
      key: "effort",
      name: "Foster et al. 2001, J Strength Cond Res",
      url: "https://doi.org/10.1519/00124278-200102000-00019",
    },
  ],
};
