/**
 * One Health Connect record, as the live sync sends it, onto the rows the
 * export import would write for the same record.
 *
 * A spot reading's `fields` hold the export's column names and units, so the
 * row handed to `spec.map` is the export row and the mapping function is the
 * export's own (`INSTANT_SPECS`). Identities are the export's too: `hc:<uuid>`
 * for the record, `hc:<uuid>:<epoch ms>` for a heart-rate sample and for a
 * sleep stage. A record therefore lands on the row an export of it already
 * wrote, and an export after the sync finds the rows the sync wrote.
 *
 * What the export import decides across records (one app per hour for heart
 * rate, one per day for totals, overlapping sessions by the app ranking)
 * needs Health Connect's priority list, which the live API does not expose.
 * The phone sends day totals already deduplicated by Health Connect
 * (`aggregateGroupByPeriod`), one workout from two apps is one workout on the
 * read (`pick-canonical-workout-rows.ts`), and the rest is left to the
 * read-time source ladder.
 */
import { HC_INSTANT_RECORD_TABLES } from "@/lib/validations/health-connect-sync";
import type {
  HcAggregate,
  HcRecord,
  HcSyncRecordType,
} from "@/lib/validations/health-connect-sync";
import type { FlowLevel, MeasurementType } from "@/generated/prisma/client";
import { tzOffsetMinutes, userDayKey } from "@/lib/tz/format";
import { hasOwnKey, ownRecord } from "@/lib/own-key";
import { importValue } from "@/lib/integrations/import-value";
import { buildHealthConnectOrigin } from "@/lib/measurements/reading-origin";

import {
  INSTANT_SPECS,
  dayKeyFromEpochDay,
  hcFlowLevel,
  hcLocalEpochDay,
  hcPeriodEpochDays,
  deviceClassFromHc,
  hcExternalId,
  hcRecordingMethod,
  hcSessionNote,
  hcHourlyMeanExternalId,
  hcHourlyPulseExternalId,
} from "./mapper";
import {
  mapCycleDetail,
  mapHeight,
  mapSkinTemperature,
  type HcCycleDetail,
} from "./records-detail";
import {
  isKnownSleepStage,
  mapHealthConnectSleepStage,
} from "./sleep-stage-map";
import { roundPendingRow, type PendingRow, type PendingWorkout } from "./sink";
import { mapWorkoutDetail } from "./workout-detail";

const HOUR_MS = 3_600_000;

/** What one record becomes. */
export type MappedRecord =
  | {
      kind: "rows";
      rows: PendingRow[];
      /** Whether the rows take the cross-source same-reading check. */
      sameReadingCheck: boolean;
      /** Parts of the record left out by the mapping, with why. */
      skipped: string[];
    }
  | { kind: "workout"; workout: PendingWorkout }
  | { kind: "cycle"; days: HcCycleDay[] }
  | { kind: "cycleDetail"; detail: HcCycleDetail }
  | { kind: "height"; heightCm: number; at: Date };

export {
  HC_CYCLE_DETAIL_CLEARED,
  type HcCycleDetail,
  type HcCycleDetailField,
  type HcCycleDetailValues,
} from "./records-detail";

/**
 * One cycle day a menstruation record names. `fromPeriod` marks a day a
 * period record fills: it yields to a flow record of the same day.
 */
export interface HcCycleDay {
  dayKey: string;
  flow: FlowLevel;
  externalId: string;
  fromPeriod: boolean;
}

const SPEC_BY_TABLE = new Map(INSTANT_SPECS.map((s) => [s.table, s]));

/**
 * Map one validated record. `timezone` names the local day of a flow record
 * that carries no zone offset of its own.
 */
export function mapLiveRecord(
  record: HcRecord,
  timezone: string,
): MappedRecord {
  const mapped = mapRecordShape(record, timezone);
  // How the record came about holds for every row it became.
  const method = hcRecordingMethod(record.recordingMethod);
  if (method !== null && mapped.kind === "rows") {
    for (const row of mapped.rows) row.recordingMethod = method;
  }
  return mapped;
}

function mapRecordShape(record: HcRecord, timezone: string): MappedRecord {
  const deviceType = deviceClassFromHc(record.deviceType ?? null);
  const origin = buildHealthConnectOrigin({
    package: record.package,
    manufacturer: record.device?.manufacturer,
    model: record.device?.model,
  });
  switch (record.type) {
    case "IntermenstrualBleedingRecord":
    case "BasalBodyTemperatureRecord":
    case "OvulationTestRecord":
    case "CervicalMucusRecord":
    case "SexualActivityRecord":
      return { kind: "cycleDetail", detail: mapCycleDetail(record, timezone) };
    case "HeightRecord":
      return { kind: "height", ...mapHeight(record) };
    case "SkinTemperatureRecord":
      return {
        kind: "rows",
        sameReadingCheck: false,
        ...mapSkinTemperature(record, deviceType, origin),
      };
    case "MenstruationFlowRecord": {
      const t = Date.parse(record.time);
      const dayKey =
        record.zoneOffsetSeconds === undefined
          ? userDayKey(new Date(t), timezone)
          : dayKeyFromEpochDay(hcLocalEpochDay(t, record.zoneOffsetSeconds));
      return {
        kind: "cycle",
        days: [
          {
            dayKey,
            flow: hcFlowLevel(record.flow),
            externalId: hcExternalId(record.id),
            fromPeriod: false,
          },
        ],
      };
    }
    case "MenstruationPeriodRecord": {
      const start = Date.parse(record.start);
      const end = Date.parse(record.end);
      const startOffset =
        record.startZoneOffsetSeconds ??
        tzOffsetMinutes(new Date(start), timezone) * 60;
      const endOffset =
        record.endZoneOffsetSeconds ??
        tzOffsetMinutes(new Date(end), timezone) * 60;
      // A period record spells its days from its local start, as the export's
      // `local_date`; each day is `hc:<uuid>:<epoch day>`.
      const days =
        end > start
          ? hcPeriodEpochDays(
              hcLocalEpochDay(start, startOffset),
              end,
              endOffset,
            )
          : [];
      return {
        kind: "cycle",
        days: days.map((d) => ({
          dayKey: dayKeyFromEpochDay(d),
          flow: "LIGHT" as const,
          externalId: hcExternalId(record.id, d),
          fromPeriod: true,
        })),
      };
    }
    case "HeartRateRecord":
      return {
        kind: "rows",
        sameReadingCheck: false,
        skipped: [],
        rows: record.samples.map((s) => {
          const t = Date.parse(s.time);
          return roundPendingRow({
            type: "PULSE",
            value: s.bpm,
            measuredAt: new Date(t),
            externalId: hcExternalId(record.id, t),
            sleepStage: null,
            deviceType,
            origin,
          });
        }),
      };
    case "SleepSessionRecord":
      return mapSleepSession(record, deviceType, origin);
    // A meal is no measurement row: the batch writes it through the meal
    // path (`@/lib/nutrition/meals/write`) before it reaches this mapper.
    case "NutritionRecord":
      return {
        kind: "rows",
        sameReadingCheck: false,
        skipped: ["meal_record"],
        rows: [],
      };
    case "MindfulnessSessionRecord":
      return mapMindfulnessSession(record, deviceType, origin);
    case "ExerciseSessionRecord":
      return {
        kind: "workout",
        workout: {
          uuid: record.id,
          start: Date.parse(record.start),
          end: Date.parse(record.end),
          exerciseType: record.exerciseType,
          externalId: hcExternalId(record.id),
          origin,
          title:
            record.title === undefined
              ? undefined
              : record.title?.trim() || null,
          notes:
            record.notes === undefined
              ? undefined
              : record.notes?.trim() || null,
          detail: mapWorkoutDetail(record),
        },
      };
    default: {
      const spec = SPEC_BY_TABLE.get(HC_INSTANT_RECORD_TABLES[record.type])!;
      // The export row: the columns the spec reads, under their own names.
      const row = ownRecord<unknown>();
      for (const [key, value] of Object.entries(record.fields)) {
        row[key] = value;
      }
      const measuredAt = new Date(Date.parse(record.time));
      const mapped = spec.map(row);
      return {
        kind: "rows",
        sameReadingCheck: true,
        skipped: mapped.length === 0 ? ["no_value"] : [],
        rows: mapped.map((m) =>
          roundPendingRow({
            type: m.type,
            value: m.value,
            measuredAt,
            externalId: hcExternalId(record.id),
            sleepStage: null,
            glucoseContext: m.glucoseContext ?? null,
            deviceType,
            origin,
          }),
        ),
      };
    }
  }
}

/**
 * A sleep session onto one row per stage (or one asleep row for a session
 * without stages). The night's title and note ride on its first row.
 */
function mapSleepSession(
  record: Extract<HcRecord, { type: "SleepSessionRecord" }>,
  deviceType: string | null,
  origin: string | null,
): MappedRecord {
  const start = Date.parse(record.start);
  const end = Date.parse(record.end);
  if (record.stages.length === 0) {
    // A session with no stages is one stretch of sleep.
    return {
      kind: "rows",
      sameReadingCheck: false,
      skipped: end > start ? [] : ["malformed"],
      rows:
        end > start
          ? [
              roundPendingRow({
                type: "SLEEP_DURATION",
                value: (end - start) / 60_000,
                measuredAt: new Date(end),
                externalId: hcExternalId(record.id),
                sleepStage: "ASLEEP",
                deviceType,
                origin,
                note: hcSessionNote(record),
              }),
            ]
          : [],
    };
  }
  const known = record.stages.some((s) => isKnownSleepStage(s.stage));
  const rows: PendingRow[] = [];
  const skipped: string[] = [];
  for (const stage of record.stages) {
    const s = Date.parse(stage.start);
    const e = Date.parse(stage.end);
    if (e <= s) {
      skipped.push("malformed");
      continue;
    }
    const mapped = mapHealthConnectSleepStage(stage.stage, known);
    if ("skip" in mapped) {
      skipped.push(mapped.skip);
      continue;
    }
    rows.push(
      roundPendingRow({
        type: "SLEEP_DURATION",
        value: (e - s) / 60_000,
        measuredAt: new Date(e),
        externalId: hcExternalId(record.id, s),
        sleepStage: mapped.stage,
        deviceType,
        origin,
      }),
    );
  }
  // The night's title and note ride on its earliest stage, so the night
  // carries them once and on the same row each time it is sent.
  const note = hcSessionNote(record);
  const first = rows.reduce<PendingRow | undefined>(
    (best, r) =>
      best === undefined ||
      r.measuredAt.getTime() - r.value * 60_000 <
        best.measuredAt.getTime() - best.value * 60_000
        ? r
        : best,
    undefined,
  );
  if (note !== undefined && first) first.note = note;
  return { kind: "rows", sameReadingCheck: false, skipped, rows };
}

/**
 * A mindfulness session onto one row: its length in minutes at its end, the
 * way an Apple Health mindful session is stored.
 */
function mapMindfulnessSession(
  record: Extract<HcRecord, { type: "MindfulnessSessionRecord" }>,
  deviceType: string | null,
  origin: string | null,
): MappedRecord {
  const start = Date.parse(record.start);
  const end = Date.parse(record.end);
  if (end <= start) {
    return {
      kind: "rows",
      sameReadingCheck: false,
      skipped: ["malformed"],
      rows: [],
    };
  }
  return {
    kind: "rows",
    sameReadingCheck: false,
    skipped: [],
    rows: [
      roundPendingRow({
        type: "MINDFUL_MINUTES",
        value: (end - start) / 60_000,
        measuredAt: new Date(end),
        externalId: hcExternalId(record.id),
        sleepStage: null,
        deviceType,
        origin,
        note: hcSessionNote(record),
      }),
    ],
  };
}

/** The measurement type a day-total metric writes. */
export const DAILY_METRIC_TYPE = {
  STEPS_COUNT_TOTAL: { type: "ACTIVITY_STEPS", factor: 1 },
  // Small calories to kcal, as the export's `energy` column.
  ACTIVE_CALORIES_TOTAL: { type: "ACTIVE_ENERGY_BURNED", factor: 1 / 1000 },
  DISTANCE_TOTAL: { type: "WALKING_RUNNING_DISTANCE", factor: 1 },
  FLOORS_CLIMBED_TOTAL: { type: "FLIGHTS_CLIMBED", factor: 1 },
  // Health Connect integrates the basal metabolic rate over the day itself
  // (`BasalMetabolicRateRecord.BASAL_CALORIES_TOTAL`); small calories to kcal.
  BASAL_CALORIES_TOTAL: { type: "BASAL_ENERGY_BURNED", factor: 1 / 1000 },
  WHEELCHAIR_PUSHES_COUNT_TOTAL: { type: "WHEELCHAIR_PUSHES", factor: 1 },
} as const satisfies Record<string, { type: MeasurementType; factor: number }>;

/** The middle of a local hour as an instant, from the hour's own offset. */
function hourMiddle(hourKey: string, zoneOffsetSeconds: number) {
  const dayKey = hourKey.slice(0, 10);
  const hour = Number(hourKey.slice(11, 13));
  // The local wall clock counted on the UTC axis, as the export's hourly
  // fold counts `epoch + offset`; the offset is taken off below.
  // eslint-disable-next-line healthlog/no-utc-day-key -- UTC by design: the local wall clock counted on the UTC axis, never a day boundary
  const localHourStart = Date.parse(`${dayKey}T00:00:00Z`) + hour * HOUR_MS;
  return {
    dayKey,
    hour,
    at: new Date(localHourStart + HOUR_MS / 2 - zoneOffsetSeconds * 1000),
  };
}

/**
 * An hourly heart-rate aggregate onto the row the export's hourly fold
 * writes: the mean at the middle of the local hour, min and max beside it.
 */
export function mapHourlyPulse(
  agg: Extract<HcAggregate, { metric: "HEART_RATE_BPM" }>,
): PendingRow {
  const { dayKey, hour, at } = hourMiddle(agg.hour, agg.zoneOffsetSeconds);
  return roundPendingRow({
    type: "PULSE",
    value: importValue(agg.avg, 1),
    valueMin: agg.min,
    valueMax: agg.max,
    measuredAt: at,
    externalId: hcHourlyPulseExternalId(dayKey, hour),
    sleepStage: null,
    deviceType: null,
  });
}

/**
 * The hourly means the phone folds itself, because Health Connect has no
 * aggregate for them: the row each becomes, and the record type it stands
 * for.
 */
export const PHONE_FOLDED_HOURLY = {
  OXYGEN_SATURATION_PCT: {
    type: "OXYGEN_SATURATION",
    record: "OxygenSaturationRecord",
  },
  RESPIRATORY_RATE_PER_MIN: {
    type: "RESPIRATORY_RATE",
    record: "RespiratoryRateRecord",
  },
} as const satisfies Record<
  string,
  { type: MeasurementType; record: HcSyncRecordType }
>;

export type PhoneFoldedHourlyMetric = keyof typeof PHONE_FOLDED_HOURLY;

export function isPhoneFoldedHourly(
  metric: string,
): metric is PhoneFoldedHourlyMetric {
  return hasOwnKey(PHONE_FOLDED_HOURLY, metric);
}

/**
 * Such an hourly mean onto the row the nightly fold writes for the raw
 * readings of that hour: the same id, the mean unrounded at the middle of the
 * local hour, as the fold stores it. Min and max ride beside it, so the day's
 * extremes (SpO2's overnight nadir) survive on the rollup as they do when the
 * fold takes the day from raw readings.
 */
export function mapPhoneFoldedHour(
  agg: Extract<HcAggregate, { metric: PhoneFoldedHourlyMetric }>,
): PendingRow {
  const { type } = PHONE_FOLDED_HOURLY[agg.metric];
  const { dayKey, hour, at } = hourMiddle(agg.hour, agg.zoneOffsetSeconds);
  return {
    type,
    value: agg.avg,
    valueMin: agg.min,
    valueMax: agg.max,
    measuredAt: at,
    externalId: hcHourlyMeanExternalId(type, dayKey, hour),
    sleepStage: null,
    deviceType: null,
  };
}
