/**
 * `GET /api/health-connect/state`: what the phone needs before it reads.
 *
 * The change tokens stay on the phone; the server keeps no cursor, because a
 * cursor here would duplicate state only Health Connect can interpret. What
 * the server does know is what it holds, per record type, and the rules a
 * batch is held to, so the app reads them here instead of carrying them.
 */
import type { MeasurementType, PrismaClient } from "@/generated/prisma/client";
import { isCycleAvailableForUser } from "@/lib/cycle/gate";
import { foldBoundary } from "@/lib/measurements/consolidation-tz";
import { isModuleEnabled } from "@/lib/modules/gate";
import { startOfLocalDayKey } from "@/lib/tz/local-day";
import { SCREEN_TIME_DAY_METRIC } from "@/lib/screen-time/categories";
import { loadFoldTimezone } from "@/lib/measurements/folded-window";
import { loadRawSampleWindowMs } from "@/lib/measurements/dense-intraday-fold-setting";
import {
  connectedDirectIntegrations,
  packagesToSkip,
} from "@/lib/import/health-connect/skip-packages";
import {
  HC_CYCLE_RECORD_TYPES,
  HC_DAILY_METRICS,
  HC_SYNC_MAX_BYTES,
  HC_SYNC_MAX_ITEMS,
  HC_SYNC_MAX_SAMPLES,
  HC_SYNC_RECORD_TYPES,
  type HcSyncRecordType,
} from "@/lib/validations/health-connect-sync";

/**
 * Request fields added after the first contract. The batch parses strictly,
 * so the app sends such a field only to a server that lists it here.
 */
export const HC_SYNC_CAPABILITIES = [
  "record-origin",
  "record-detail",
  "workout-detail",
  "gzip",
  "day-total-replaces",
  "meal-replaces",
] as const;

/** Batches per account per minute, the bucket the batch route enforces. */
export const HC_BATCHES_PER_MINUTE = 60;

/** The measurement type a record type's newest reading is read from. */
const NEWEST_TYPE: Record<
  Exclude<
    HcSyncRecordType,
    | "ExerciseSessionRecord"
    | "NutritionRecord"
    | "HeightRecord"
    | (typeof HC_CYCLE_RECORD_TYPES)[number]
  >,
  MeasurementType
> = {
  WeightRecord: "WEIGHT",
  BodyFatRecord: "BODY_FAT",
  LeanBodyMassRecord: "LEAN_BODY_MASS",
  BloodPressureRecord: "BLOOD_PRESSURE_SYS",
  RestingHeartRateRecord: "RESTING_HEART_RATE",
  HeartRateVariabilityRmssdRecord: "HRV_RMSSD",
  OxygenSaturationRecord: "OXYGEN_SATURATION",
  RespiratoryRateRecord: "RESPIRATORY_RATE",
  BloodGlucoseRecord: "BLOOD_GLUCOSE",
  BodyTemperatureRecord: "BODY_TEMPERATURE",
  Vo2MaxRecord: "VO2_MAX",
  HeartRateRecord: "PULSE",
  SleepSessionRecord: "SLEEP_DURATION",
  BodyWaterMassRecord: "TOTAL_BODY_WATER",
  BoneMassRecord: "BONE_MASS",
  MindfulnessSessionRecord: "MINDFUL_MINUTES",
  SkinTemperatureRecord: "BODY_TEMPERATURE_DEVIATION",
};

/**
 * The record types and day totals the batch takes right now. Meals and water
 * sit behind the opt-in nutrients module, menstruation behind the cycle
 * module, with the batch's own checks: a type the batch would answer
 * `skipped` while its module is off is not asked for. The phone marks a
 * type's history read once its batches are answered, so a type it read while
 * the module was off came back empty for good; a type listed only once the
 * module is on is read from its beginning on the next run.
 */
async function wantedNow(userId: string) {
  const [nutrients, cycle] = await Promise.all([
    isModuleEnabled(userId, "nutrients"),
    isCycleAvailableForUser(userId),
  ]);
  const cycleTypes: ReadonlySet<string> = new Set(HC_CYCLE_RECORD_TYPES);
  const types = HC_SYNC_RECORD_TYPES.filter((type) =>
    type === "NutritionRecord"
      ? nutrients
      : cycleTypes.has(type)
        ? cycle
        : true,
  );
  return {
    types,
    aggregates: [
      ...HC_DAILY_METRICS.filter(
        (metric) => metric !== "HYDRATION_VOLUME_TOTAL" || nutrients,
      ),
      "HEART_RATE_BPM",
      SCREEN_TIME_DAY_METRIC,
      // Hourly SpO2 before `rawDenseFrom`, for as long as SpO2 is asked for.
      ...(types.includes("OxygenSaturationRecord")
        ? ["OXYGEN_SATURATION_PCT"]
        : []),
    ],
  };
}

export async function buildHealthConnectState(
  prisma: PrismaClient,
  input: { userId: string; tokenExpiresAt: Date | null; now?: Date },
) {
  const now = input.now ?? new Date();
  const types = Object.values(NEWEST_TYPE);
  const [
    wanted,
    integrations,
    tz,
    rawWindowMs,
    newest,
    workout,
    meal,
    cycleDay,
    account,
  ] = await Promise.all([
    wantedNow(input.userId),
    connectedDirectIntegrations(prisma, input.userId),
    loadFoldTimezone(prisma, input.userId),
    loadRawSampleWindowMs(prisma),
    // One indexed probe per type: the newest live Health Connect row.
    prisma.$queryRaw<Array<{ type: MeasurementType; at: Date | null }>>`
      SELECT t.type::text AS type, m.measured_at AS at
        FROM unnest(${types}::text[]) AS t(type)
        LEFT JOIN LATERAL (
          SELECT measured_at FROM measurements
           WHERE user_id = ${input.userId}
             AND type = t.type::measurement_type
             AND source = 'HEALTH_CONNECT'::measurement_source
             AND deleted_at IS NULL
           ORDER BY measured_at DESC
           LIMIT 1
        ) m ON true`,
    prisma.workout.findFirst({
      where: { userId: input.userId, source: "HEALTH_CONNECT" },
      orderBy: { startedAt: "desc" },
      select: { startedAt: true },
    }),
    prisma.mealEntry.findFirst({
      where: { userId: input.userId, source: "HEALTH_CONNECT" },
      orderBy: { occurredAt: "desc" },
      select: { occurredAt: true },
    }),
    prisma.cycleDayLog.findFirst({
      where: {
        userId: input.userId,
        source: "HEALTH_CONNECT",
        deletedAt: null,
      },
      orderBy: { date: "desc" },
      select: { date: true },
    }),
    prisma.user.findUnique({
      where: { id: input.userId },
      select: { storeWorkoutRoutes: true },
    }),
  ]);
  // A cycle day is a calendar date; its newest is that day's local start.
  const cycleAt = cycleDay ? startOfLocalDayKey(cycleDay.date, tz) : null;
  const cycleTypes: ReadonlySet<string> = new Set(HC_CYCLE_RECORD_TYPES);
  const byType = new Map(newest.map((r) => [r.type, r.at]));
  const typesOut: Record<string, { newestAt: string | null }> = {};
  const rawFrom = foldBoundary(now, rawWindowMs, tz).toISOString();
  for (const recordType of HC_SYNC_RECORD_TYPES) {
    const at =
      recordType === "ExerciseSessionRecord"
        ? (workout?.startedAt ?? null)
        : recordType === "NutritionRecord"
          ? (meal?.occurredAt ?? null)
          : // A height lands on the profile, which keeps no history.
            recordType === "HeightRecord"
            ? null
            : cycleTypes.has(recordType)
              ? cycleAt
              : (byType.get(
                  NEWEST_TYPE[recordType as keyof typeof NEWEST_TYPE],
                ) ?? null);
    typesOut[recordType] = { newestAt: at ? at.toISOString() : null };
  }

  return {
    serverNow: now.toISOString(),
    tokenExpiresAt: input.tokenExpiresAt?.toISOString() ?? null,
    wantedTypes: wanted.types,
    wantedAggregates: wanted.aggregates,
    skipPackages: [...packagesToSkip(integrations)].sort(),
    rawHeartRateDays: Math.round(rawWindowMs / 86_400_000),
    // The instant the export import and the nightly fold split heart rate
    // and SpO2 at: day-aligned in the account's zone, so a day is never half
    // raw. The fold takes both at the same age, the operator's window
    // (`loadRawSampleWindowMs`), a century while the fold is off.
    rawHeartRateFrom: rawFrom,
    rawDenseFrom: rawFrom,
    historyFrom: null,
    // The batch drops a route while this is off (`keepsRoutes` in
    // `import/health-connect/workout-detail.ts`), so the phone need not send it.
    storesRoutes: account?.storeWorkoutRoutes === true,
    capabilities: [...HC_SYNC_CAPABILITIES],
    types: typesOut,
    limits: {
      maxItems: HC_SYNC_MAX_ITEMS,
      maxSamples: HC_SYNC_MAX_SAMPLES,
      maxBytes: HC_SYNC_MAX_BYTES,
      batchesPerMinute: HC_BATCHES_PER_MINUTE,
      backfillWindowDays: 7,
      maxInFlight: 1,
    },
  };
}
