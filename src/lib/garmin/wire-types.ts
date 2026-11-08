/**
 * Garmin Personal API wire shapes, the parts the sync reads.
 *
 * Taken from Garmin's published OpenAPI document (Personal API 1.0.0). Every
 * field is optional and nullable on purpose: a day without data comes back as
 * an object whose fields are all null, and the live service has been seen to
 * send epoch milliseconds where the document says a date-time string (sleep
 * window instants, weigh-in instants). The mappers in `./map.ts` accept both.
 */

/** An instant as Garmin sends it: epoch ms, or an ISO-like string without zone. */
export type GarminInstant = number | string | null | undefined;

/** `GET /usersummary-service/v2/dailysummaries` → `{ data: [...] }`. */
export interface GarminDailySummary {
  calendarDate?: string | null;
  includesWellnessData?: boolean | null;
  movement?: {
    steps?: { value?: number | null; distanceInMeters?: number | null } | null;
    floorsAscended?: { value?: number | null } | null;
  } | null;
  calories?: { burnedActive?: number | null } | null;
  heartRate?: { restingValue?: number | null } | null;
  stress?: { avgLevel?: number | null; maxLevel?: number | null } | null;
  bodyBattery?: {
    maxValue?: number | null;
    minValue?: number | null;
    chargedValue?: number | null;
    drainedValue?: number | null;
  } | null;
  intensityMinutes?: {
    moderate?: number | null;
    vigorous?: number | null;
  } | null;
}

export interface GarminDailySummaryEnvelope {
  data?: GarminDailySummary[] | null;
}

/** One entry of `GET /sleep-service/sleep/dailySleepSummariesByDate`. */
export interface GarminSleepSummary {
  id?: number | string | null;
  calendarDate?: string | null;
  sleepTimeSeconds?: number | null;
  sleepEndTimestampGMT?: GarminInstant;
  deepSleepSeconds?: number | null;
  lightSleepSeconds?: number | null;
  remSleepSeconds?: number | null;
  awakeSleepSeconds?: number | null;
  averageSpO2Value?: number | null;
  averageRespirationValue?: number | null;
  /** Daytime nap total, seconds. */
  napTimeSeconds?: number | null;
  /** Average stress through the night, 0–100 (Personal API: `avgSleepStress`). */
  avgSleepStress?: number | null;
  /** Nightly sleep need: `sleepNeed.actual` in minutes. */
  sleepNeed?: { actual?: number | null; baseline?: number | null } | null;
  sleepScores?: Record<
    string,
    { value?: number | null; qualifierKey?: string | null } | null
  > | null;
}

/** `GET /fitnessage-service/fitnessage/v2/{calendarDate}`. */
export interface GarminFitnessAge {
  fitnessAge?: number | null;
  achievableFitnessAge?: number | null;
  chronologicalAge?: number | null;
  lastUpdated?: GarminInstant;
}

/** `GET /wellness-service/wellness/daily/spo2acclimation/{calendarDate}`. */
export interface GarminSpo2Acclimation {
  calendarDate?: string | null;
  averageSpO2?: number | null;
  lowestSpO2?: number | null;
  latestSpO2?: number | null;
  lastSevenDaysAvgSpO2?: number | null;
}

/** One entry of Garmin's food diary (`/nutrition-service/food/logs/{date}`). */
export interface GarminFoodEntry {
  calories?: number | null;
  carbs?: number | null;
  protein?: number | null;
  fat?: number | null;
  fiber?: number | null;
  servings?: number | null;
}

export interface GarminFoodLogDay {
  mealDate?: string | null;
  loggedFoodsWithServingSizes?: GarminFoodEntry[] | null;
  mealDetails?: GarminFoodEntry[] | null;
}

/** `GET /hrv-service/hrv/daily/{fromDate}/{toDate}`. */
export interface GarminHrvEnvelope {
  hrvSummaries?: Array<{
    calendarDate?: string | null;
    /** Average overnight HRV. Garmin measures RMSSD. */
    lastNightAvg?: number | null;
    /** Rolling 7-night average of the same measure. */
    weeklyAvg?: number | null;
  }> | null;
}

/** One weigh-in. Masses are grams on the live service, whatever the document says. */
export interface GarminWeighIn {
  samplePk?: number | string | null;
  date?: GarminInstant;
  timestampGMT?: GarminInstant;
  calendarDate?: string | null;
  weight?: number | null;
  bmi?: number | null;
  bodyFat?: number | null;
  bodyWater?: number | null;
  boneMass?: number | null;
  muscleMass?: number | null;
  visceralFat?: number | null;
  sourceType?: string | null;
}

/** `GET /weight-service/weight/range/{start}/{end}?includeAll=true`. */
export interface GarminWeightRangeEnvelope {
  dailyWeightSummaries?: Array<{
    summaryDate?: string | null;
    latestWeight?: GarminWeighIn | null;
    allWeightMetrics?: GarminWeighIn[] | null;
  }> | null;
}

/** One entry of `GET /activitylist-service/activities/search/activities`. */
export interface GarminActivity {
  activityId?: number | string | null;
  startTimeGMT?: string | null;
  beginTimestamp?: number | null;
  activityType?: { typeKey?: string | null } | null;
  distance?: number | null;
  duration?: number | null;
  elapsedDuration?: number | null;
  movingDuration?: number | null;
  elevationGain?: number | null;
  calories?: number | null;
  averageHR?: number | null;
  maxHR?: number | null;
  steps?: number | null;
  aerobicTrainingEffect?: number | null;
  anaerobicTrainingEffect?: number | null;
  activityTrainingLoad?: number | null;
}

/** A date the menstrual-cycle service sends either bare or wrapped. */
export type GarminCycleDate =
  | string
  | { localDate?: string | null; date?: string | null }
  | null
  | undefined;

/** `GET /periodichealth-service/menstrualcycle/summary/{calendarDate}`. */
export interface GarminCycleSummary {
  startDate?: GarminCycleDate;
  periodLength?: number | null;
  predictedCycle?: boolean | null;
  pregnancyCycle?: boolean | null;
}

/**
 * The intraday answers. Shapes taken from real responses a self-hoster
 * shared (one day each, identifiers removed), not only from the document:
 * the rows are arrays whose columns a descriptor list names, timestamps in
 * the rows are epoch milliseconds, and the window instants are GMT and
 * local wall-clock strings without a zone.
 */

/** `GET /wellness-service/wellness/dailyHeartRate?date=YYYY-MM-DD`. */
export interface GarminDailyHeartRate {
  calendarDate?: string | null;
  startTimestampGMT?: GarminInstant;
  endTimestampGMT?: GarminInstant;
  startTimestampLocal?: string | null;
  endTimestampLocal?: string | null;
  heartRateValueDescriptors?: Array<{
    index?: number | null;
    key?: string | null;
  }> | null;
  /** `[timestamp, heartrate]` rows; a gap carries a null heart rate. */
  heartRateValues?: Array<Array<number | null> | null> | null;
}

/** `GET /wellness-service/wellness/daily/spo2acclimation/{calendarDate}`. */
export interface GarminSpo2Day {
  calendarDate?: string | null;
  startTimestampGMT?: GarminInstant;
  endTimestampGMT?: GarminInstant;
  startTimestampLocal?: string | null;
  endTimestampLocal?: string | null;
  spO2SingleValuesDescriptorList?: Array<{
    spo2ValueDescriptorIndex?: number | null;
    spo2ValueDescriptorKey?: string | null;
  }> | null;
  /** Often null, even on a day with readings: the hourly averages carry them. */
  spO2SingleValues?: Array<Array<number | boolean | null> | null> | null;
  spO2HourlyAveragesDescriptorList?: Array<{
    spo2ValueDescIndex?: number | null;
    spo2ValueDescKey?: string | null;
  }> | null;
  /** `[timestamp, spo2Level, monitoringEnvironmentLevel]`, one per hour. */
  spO2HourlyAverages?: Array<Array<number | null> | null> | null;
}

/** `GET /hrv-service/hrv/{calendarDate}`: one night's readings. */
export interface GarminHrvDay {
  hrvSummary?: { calendarDate?: string | null } | null;
  hrvReadings?: Array<{
    hrvValue?: number | null;
    readingTimeGMT?: GarminInstant;
    readingTimeLocal?: string | null;
  } | null> | null;
  startTimestampGMT?: GarminInstant;
  endTimestampGMT?: GarminInstant;
  startTimestampLocal?: string | null;
  endTimestampLocal?: string | null;
}
