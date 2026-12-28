/**
 * v1.29 — shared client-side DTOs for the `/insights/nutrients` cards.
 * Mirror the Zod response schemas in `src/lib/validations/nutrients.ts`
 * (`nutrientDailySeriesSchema` / `nutrientOverviewSchema`) — kept as
 * plain interfaces here so the client components stay decoupled from
 * the server-only Zod module graph.
 */

export interface ResolvedNutrientReferenceDto {
  /** The body that set the value; absent on an older server (read as EFSA). */
  authority?: "EFSA" | "IOM" | "NIH ODS";
  kind: "PRI" | "AI" | "safeLevel";
  direction: "target" | "upperGuidance";
  value: number;
  source: string;
}

export interface NutrientDailySeries {
  nutrient: string;
  unit: string;
  windowDays: number;
  days: Array<{
    day: string;
    amount: number;
    bySource?: NutrientAmountBySource;
    /** the app behind the Health Connect amount, by name. */
    sourceApp?: string | null;
    aboveUpperLimit?: boolean | null;
    /** false is a missing day, its amount 0 only a placeholder. */
    logged?: boolean;
    /** today, still running. */
    partial?: boolean;
  }>;
  reference: ResolvedNutrientReferenceDto | null;
  /** The target the person set for this nutrient; absent on an older server. */
  personalTarget?: NutrientPersonalTargetDto | null;
  upperLimit?: NutrientUpperLimitDto | null;
  /** the line the series is measured against. */
  effectiveTarget?: EffectiveNutrientTargetDto | null;
  /** the finished days of the window, summarised. */
  summary?: NutrientPeriodSummaryDto;
  /** the first day the record holds any nutrient. */
  firstDay?: string | null;
}

/** the person's own target, else the reference, resolved once. */
export interface EffectiveNutrientTargetDto {
  value: number;
  origin: "personal" | "reference";
  direction: "target" | "limit";
}

/** mirrors `nutrientPeriodSummarySchema`. */
export interface NutrientPeriodSummaryDto {
  mean: number | null;
  loggedDays: number;
  coverageDays: number;
  percent: number | null;
  percentOf: "personal" | "reference" | null;
  daysAboveLimit: number | null;
  daysAboveUpperLimit: number | null;
  daysWithIntake: number;
}

/** mirrors `nutrientEnergySharesSchema`. */
export interface NutrientEnergySharesDto {
  days: number;
  carbohydrates: number;
  fat: number;
  protein: number;
  alcohol: number | null;
  proteinPerKg: number | null;
}

/** A daily amount the person set: one to reach, or one to stay under. */
export interface NutrientPersonalTargetDto {
  value: number;
  direction: "target" | "limit";
}

/** An amount split by the sources that counted; any other is absent. */
export type NutrientAmountBySource = Partial<
  Record<
    | "APPLE_HEALTH"
    | "HEALTH_CONNECT"
    | "EXTERNAL"
    | "SPARKYFITNESS"
    | "MANUAL"
    | "SUPPLEMENT",
    number
  >
>;

/** v1.43 — the tolerable upper intake level the server judged against. */
export interface NutrientUpperLimitDto {
  value: number;
  unit: string;
  scope: "total" | "supplemental";
  /** The chemical form the level covers; `null` for the nutrient as such. */
  form?:
    "retinol" | "folic_acid" | "magnesium_salts" | "alpha_tocopherol" | null;
  source: string;
}

export interface NutrientOverviewRow {
  nutrient: string;
  unit: string;
  latestDay: string;
  latestAmount: number;
  daysWithData: number;
  /** v1.43 — absent on an older server. */
  latestBySource?: NutrientAmountBySource;
  upperLimit?: NutrientUpperLimitDto | null;
  latestAboveUpperLimit?: boolean | null;
  /** absent on an older server. */
  summary?: NutrientPeriodSummaryDto;
  effectiveTarget?: EffectiveNutrientTargetDto | null;
}

/**
 * Non-null only when `nutrients` is empty AND the most recent
 * `nutrient.batch.ingest` audit row shows a call that landed nothing —
 * `topReason` is the most common of the closed skip-reason codes
 * (`unit_mismatch` | `value_out_of_range` | `day_invalid` |
 * `upsert_failed`) from that call.
 */
export interface NutrientLastIngestAttempt {
  at: string;
  topReason: string;
}

export interface NutrientIntakeOverview {
  windowDays: number;
  nutrients: NutrientOverviewRow[];
  energyShares?: NutrientEnergySharesDto | null;
  firstDay?: string | null;
  lastAttempt: NutrientLastIngestAttempt | null;
}
