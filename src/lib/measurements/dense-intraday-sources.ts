/**
 * What the dense hourly fold (`dense-intraday-retention.ts`) takes: the
 * dense-tier types, and for each source the types it stores one row per
 * intraday sample of. The `folded_window` ingest guard (`folded-window.ts`)
 * reads the same map, so a source's raw samples are refused at ingest for
 * exactly the hours the fold has taken from it.
 */
import type {
  MeasurementSource,
  MeasurementType,
  Prisma,
} from "@/generated/prisma/client";

/**
 * The dense types a person's own health store writes sample by sample: the
 * set Apple Health and Health Connect both fold, and the one the fold repair
 * and the hourly rebuild walk. Its order is load-bearing: the fold repair keys
 * its resume position on it.
 *
 *   - `HEART_RATE_VARIABILITY` + `PULSE`: the daytime shape the Stress engine
 *     reads.
 *   - `OXYGEN_SATURATION`: sampled through the day and overnight; folded to
 *     hourly means with the daily min/max kept on the rollup tier (the lowest
 *     sample is the overnight nadir, the figure that matters, not the mean).
 */
export const HEALTH_STORE_DENSE_TYPES: ReadonlySet<MeasurementType> =
  new Set<MeasurementType>([
    "HEART_RATE_VARIABILITY",
    "PULSE",
    "OXYGEN_SATURATION",
  ]);

/**
 * The sources whose raw dense samples fold, and which dense types of each.
 * A source belongs here only for a type it stores sample by sample through
 * the day; a type it stores as one value a day (a nightly SpO2 average, a
 * recovery's HRV) is no intraday stream, and folding that row would only
 * move it to another hour.
 *
 *   - Apple Health and Health Connect: the health-store set. Both write the
 *     samples of an export raw, and without the fold every new export would
 *     add another quarter of minute-by-minute heart rate. Health Connect also
 *     folds `RESPIRATORY_RATE`: a watch writes about a thousand readings a
 *     day, and the daily-mean drain that takes Apple Health's reads no other
 *     source.
 *   - Google Health: heart rate, one row per sample from the `heart-rate`
 *     collection (SpO2 comes from the daily collection). A full-history
 *     backfill brought tens of millions of these onto one account (#1297).
 *   - Oura: heart rate, a reading every few minutes from the `heartrate`
 *     collection (SpO2 is the nightly average).
 *   - Garmin: heart rate through the day (`dailyHeartRate`, one reading every
 *     two minutes), SpO2 readings (`spo2acclimation`) and the overnight HRV
 *     readings (`hrv/{date}`). Garmin also writes one SpO2 and one HRV value
 *     a night under the same types; those are not samples, and only rows
 *     under its sample prefix fold (`DENSE_INTRADAY_SAMPLE_PREFIX`).
 *     Only Garmin folds `HRV_RMSSD` (a reading every five minutes of a night);
 *     the health stores keep their RMSSD samples as they came.
 *
 * Fitbit does not sync intraday heart rate, and WHOOP, Withings and Polar
 * write dense types only as one value per recovery, night or spot check, so
 * none of them is here.
 *
 * Each source folds into its OWN `stats:` rows, so an hour two sources both
 * covered keeps one mean per source, the same way the raw samples kept their
 * source. The walk runs in this order.
 */
export const DENSE_INTRADAY_FOLD_TYPES_BY_SOURCE = {
  APPLE_HEALTH: HEALTH_STORE_DENSE_TYPES,
  HEALTH_CONNECT: new Set<MeasurementType>([
    ...HEALTH_STORE_DENSE_TYPES,
    "RESPIRATORY_RATE",
  ]),
  GOOGLE_HEALTH: new Set<MeasurementType>(["PULSE"]),
  OURA: new Set<MeasurementType>(["PULSE"]),
  GARMIN: new Set<MeasurementType>(["PULSE", "OXYGEN_SATURATION", "HRV_RMSSD"]),
} as const satisfies Partial<
  Record<MeasurementSource, ReadonlySet<MeasurementType>>
>;

export type DenseIntradayFoldSource =
  keyof typeof DENSE_INTRADAY_FOLD_TYPES_BY_SOURCE;

/**
 * Every type some source folds here. Each folds HOURLY; one grain for the
 * whole tier.
 *
 * A type may sit in the daily-mean drain (`HIGH_FREQUENCY_MEAN_TYPES`) as
 * well, but never for the same source: two drains over one source's rows
 * would corrupt the value. `RESPIRATORY_RATE` is the one that does: the
 * daily drain takes Apple Health's readings and no others, so Health
 * Connect's fold here. `dense-intraday-drain-exemption.test.ts` holds it.
 */
export const DENSE_INTRADAY_RETENTION_TYPES: ReadonlySet<MeasurementType> =
  new Set<MeasurementType>(
    Object.values(DENSE_INTRADAY_FOLD_TYPES_BY_SOURCE).flatMap(
      (types: ReadonlySet<MeasurementType>) => [...types],
    ),
  );

/** Every source the fold walks, in walk order. */
export const DENSE_INTRADAY_FOLD_SOURCES = Object.keys(
  DENSE_INTRADAY_FOLD_TYPES_BY_SOURCE,
) as readonly DenseIntradayFoldSource[];

/**
 * The fold sources whose rows the server pulled from a provider itself. A
 * client can hold one of these rows only because `/api/sync/changes` served
 * it, so when the fold removes them the feed has to say so: the nightly fold
 * leaves tombstones for them, and a fold of an older backlog expires the
 * account's delta cursors instead (`dense-intraday-retention.ts`).
 *
 * Apple Health and Health Connect samples come from the person's own health
 * store, uploaded by the device or imported from its export, and the fold has
 * deleted them outright since v1.42. No client reads the feed for them: the
 * iOS app reads its own HealthKit store and has no feed consumer.
 */
export const SERVER_PULLED_FOLD_SOURCES: ReadonlySet<MeasurementSource> =
  new Set<DenseIntradayFoldSource>(["GOOGLE_HEALTH", "OURA", "GARMIN"]);

/**
 * For a source that also writes one value a day or a night under a dense
 * type, the externalId prefix its intraday samples carry. Only a row under
 * the prefix is a sample: the fold takes it, the ingest guard checks it, and
 * a row outside it (Garmin's nightly SpO2 and HRV) is never folded. A source
 * not named here has every row a sample, as before.
 */
export const DENSE_INTRADAY_SAMPLE_PREFIX: Partial<
  Record<DenseIntradayFoldSource, string>
> = {
  GARMIN: "intraday:",
};

function samplePrefixOf(source: MeasurementSource): string | undefined {
  return (DENSE_INTRADAY_SAMPLE_PREFIX as Partial<Record<string, string>>)[
    source
  ];
}

/** Whether a row of `source` with this externalId is an intraday sample. Pure. */
export function isDenseIntradaySample(
  source: MeasurementSource,
  externalId: string | null,
): boolean {
  const prefix = samplePrefixOf(source);
  if (prefix === undefined) return true;
  return externalId !== null && externalId.startsWith(prefix);
}

/**
 * The scan scope of `source`'s samples: the source, and for a source with a
 * sample prefix the prefix. Spread into a fold's `where`.
 */
export function denseSampleScope(source: DenseIntradayFoldSource): {
  source: DenseIntradayFoldSource;
  externalId?: { startsWith: string };
} {
  const prefix = samplePrefixOf(source);
  return prefix === undefined
    ? { source }
    : { source, externalId: { startsWith: prefix } };
}

/**
 * The externalId filter a read of `source`'s samples adds: the prefix for a
 * source that has one, else "any externalId".
 */
export function denseSampleExternalIdFilter(
  source: MeasurementSource,
): NonNullable<Prisma.MeasurementWhereInput["externalId"]> {
  const prefix = samplePrefixOf(source);
  return prefix === undefined ? { not: null } : { startsWith: prefix };
}
