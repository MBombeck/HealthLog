/**
 * The score page's payload: `detail` on `GET /api/insights/derived` for the
 * HealthLog scores that have a page of their own (feature key
 * `insights.score-detail-v2`).
 *
 * One shape for every score, so both clients draw one page from it: the day
 * the page describes, its score and band, the person's 30-day mean, the
 * window's daily values for the bars, the day's parts with what each was
 * scored from against the person's usual, and the method as criteria rows.
 * Everything here is resolved on the server; a client formats it and never
 * derives a value, a usual, a band or a comparison of its own.
 *
 * Client-safe: types and constants only.
 */
import type { ScoreObserved, ScoreUsual } from "@/lib/insights/derived/types";

/** The scores that serve a `detail`. */
export const SCORE_DETAIL_IDS = [
  "READINESS",
  "SLEEP_SCORE",
  "HEALTH_SCORE",
  "STRESS_SCORE",
  "STRAIN_SCORE",
] as const;
export type ScoreDetailId = (typeof SCORE_DETAIL_IDS)[number];

/** The days a page can pick from, today included, and its bars cover. */
export const SCORE_DETAIL_WINDOW_DAYS = 30;

export function isScoreDetailId(metric: string): metric is ScoreDetailId {
  return (SCORE_DETAIL_IDS as readonly string[]).includes(metric);
}

export type ScoreDetailBand = "green" | "yellow" | "red";

/**
 * What a part was scored from. `label` is set only where one number cannot
 * say it (a blood pressure pair, a lipid panel, a questionnaire total) and
 * is then shown as given.
 */
export interface ScoreDetailObserved extends ScoreObserved {
  label: string | null;
}

export interface ScoreDetailComponent {
  /** The part's key within its score (`rhr`, `sufficiency`, `BLOOD_PRESSURE`). */
  key: string;
  /** The part's own 0 to 100, null when it had nothing to score that day. */
  value: number | null;
  /** Its weight in the blend that day, 0 to 1; null when not known for the day. */
  weight: number | null;
  observed: ScoreDetailObserved | null;
  usual: ScoreUsual | null;
  /** The web path of the part's own page or value list (level 2). */
  valuesRoute: string | null;
}

export interface ScoreDetailDay {
  /** Local calendar day, `YYYY-MM-DD`. */
  day: string;
  /** 0 to 100, whole points. */
  value: number;
}

export interface ScoreMethodInput {
  /** The part's key, as in `components[].key`. */
  key: string;
  /** Its base weight in the blend, 0 to 1; null when the parts are not weighted. */
  weight: number | null;
  /**
   * What the part reads: the latest `count` days or nights, against a
   * baseline of `against` days when it is scored against the person's own
   * usual.
   */
  window: { unit: "day" | "night"; count: number; against: number | null };
}

export interface ScoreMethodCriterion {
  range: { min: number; max: number };
  band: ScoreDetailBand;
}

export interface ScoreMethod {
  /** Who made the number: HealthLog's blend, its estimate, or a device. */
  origin: "computed" | "estimate" | "device";
  inputs: ScoreMethodInput[];
  /** The bands, best first. Empty for a device's number, which has none. */
  criteria: ScoreMethodCriterion[];
  /** The fewest parts a score is made from, of how many; null when no floor. */
  minimum: { count: number; of: number } | null;
  /** The cited standard. */
  standard: { name: string; url: string } | null;
  /**
   * The study or guideline behind each input that has one of its own,
   * listed under the standard: `key` is the input's key.
   */
  references: Array<{ key: string; name: string; url: string }>;
  /** The local day the calculation last changed, `YYYY-MM-DD`; null when never. */
  revised: string | null;
}

export interface ScoreDetail {
  metric: ScoreDetailId;
  /** The day the page describes (the `day` asked for, else the newest scored day). */
  day: string;
  /** The reader's local today: the last day a page can pick. */
  today: string;
  /** The day's score, the same number as its bar; null when the day has none. */
  score: number | null;
  /** The day's band; null with no score, and for a device's own number. */
  band: ScoreDetailBand | null;
  /** How many parts counted that day, of how many the score knows. */
  coverage: { present: number; required: number };
  /** The mean of the window's daily values. */
  comparison: { mean30: number | null };
  /**
   * The health score's pillars held back that day for safety signposting
   * (a questionnaire answer that points to support); the page says so with
   * the way to that support. Empty for every other score and day.
   */
  withheld: string[];
  /** The day's parts, heaviest first. Empty for a score without parts. */
  components: ScoreDetailComponent[];
  /** The window's daily values, oldest first; a day without a score is absent. */
  days: ScoreDetailDay[];
  method: ScoreMethod;
}
