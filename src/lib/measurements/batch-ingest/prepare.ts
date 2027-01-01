/**
 * First pass of the batch ingest: map each posted entry to the row it would
 * become, or to the per-entry refusal that keeps it out. Nothing is written
 * here; hourly sums are validated and set aside for their own write.
 */
import { sentComputedAt } from "@/lib/measurements/computed-at";
import { storedReplaces } from "@/lib/measurements/day-total-replaces";
import type { MeasurementType, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { buildAppleHealthOrigin } from "@/lib/measurements/reading-origin";
import { isStorableTimeZone } from "@/lib/tz/reading-zone";
import { zonesKnownToPostgres } from "@/lib/tz/reading-zone-sql";
import { EXTERNAL_SOURCE } from "@/lib/measurements/external-source";
import {
  CUMULATIVE_HK_TYPES,
  isAggregatedBucketExternalId,
  mapAppleHealthEntry,
  targetsAggregatedBucket,
} from "@/lib/measurements/apple-health-mapping";
import { DAY_TOTAL_ID_RE } from "@/lib/measurements/cumulative-day-sum";
import { canonicalDailyTimestamp } from "@/lib/measurements/consolidation-tz";
import { localDayWindow } from "@/lib/tz/local-day";
import { isCalendarDateKey } from "@/lib/tz/date-only";
import {
  classifyHourBucket,
  HOUR_BUCKET_SKIP_REASONS,
  parseHourBucketId,
  type HourBucketEntry,
  type HourBucketId,
} from "@/lib/measurements/intraday-hour-buckets";
import { resolveStoredTimezone } from "@/lib/tz/resolver";
import { isPlausibleEntryInstant } from "@/lib/validations/entry-instant";
import {
  classifyExternalId,
  UNSTABLE_EXTERNAL_ID_REASON,
  type UnstableExternalIdShape,
} from "@/lib/validations/external-id";
import { validateMeasurementRange } from "@/lib/validations/measurement";
import {
  scoredAssessmentInstrument,
  type AppleHealthAssessmentEntry,
} from "@/lib/mental-health/apple-health-assessment";

import {
  isStatsExternalId,
  outOfRangeResult,
  type BatchIngestEntry,
  type BatchIngestInput,
  type EntryResult,
  type PreparedEntry,
} from "./entries";
import { intervalReadingTime } from "./interval-in-progress";

export interface PreparedBatch {
  prepared: PreparedEntry[];
  results: EntryResult[];
  unstableShapes: UnstableExternalIdShape[];
  /** Hourly sums for the intraday profile, written after the measurements. */
  hourWrites: HourBucketEntry[];
  /** The zone the hours are cut in, resolved when the batch carried one. */
  accountTz: string | undefined;
  /**
   * PHQ-9 / GAD-7 scored assessments. A screener is an administration, not a
   * measurement, so it is written to the screener history after the
   * measurements (`writeAppleHealthAssessments`).
   */
  assessments: AppleHealthAssessmentEntry[];
}

export async function prepareBatch(
  input: Pick<
    BatchIngestInput,
    "user" | "scoped" | "ingestTokenId" | "entries"
  >,
): Promise<PreparedBatch> {
  const { user, scoped, entries } = input;
  const ingestTokenId = scoped ? input.ingestTokenId : null;
  const batch: PreparedBatch = {
    prepared: [],
    results: new Array(entries.length),
    unstableShapes: [],
    hourWrites: [],
    accountTz: undefined,
    assessments: [],
  };
  const batchNow = new Date();
  const storableZones = await resolveStorableZones(entries);
  // A token's day total is placed on the day it names, in this zone when the
  // entry carries none (`dayTotalInstant`).
  const dayTotalTz =
    scoped && entries.some((e) => DAY_TOTAL_ID_RE.test(e.externalId))
      ? await resolveStoredTimezone(user.timezone)
      : undefined;

  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];

    // The `(user_id, type, source, external_id)` dedup key above is only
    // idempotent while the id is STABLE across client launches. An id
    // that rotates per process (an object description carrying a memory
    // address) never matches its own earlier row, so every sync sweep
    // mints a fresh measurement. Refused per entry, like the range and
    // timestamp guards below — one malformed row must not stop the other
    // 499 from landing.
    const unstable = classifyExternalId(entry.externalId);
    if (unstable) {
      batch.unstableShapes.push(unstable);
      batch.results[index] = {
        index,
        status: "skipped",
        reason: UNSTABLE_EXTERNAL_ID_REASON,
      };
      continue;
    }

    const instrument = scoredAssessmentInstrument(entry.hkIdentifier);
    if (instrument) {
      batch.assessments.push({
        index,
        instrument,
        value: entry.value,
        startDate: entry.startDate,
        externalId: entry.externalId,
        answers: entry.assessmentAnswers,
        source: entry.source,
      });
      continue;
    }

    // An hourly sum of a summed type (`stats:<HK>:<YYYY-MM-DD>T<HH>`, ios #77)
    // is never a measurement: it lands in the intraday profile behind the
    // same-time baseline, and the day's total stays the day row. Validated
    // here, written after the measurements.
    const hourId = parseHourBucketId(entry.externalId);
    if (hourId) {
      await prepareHourEntry(batch, {
        index,
        entry,
        hourId,
        user,
        scoped,
        batchNow,
      });
      continue;
    }

    const prepared = prepareMeasurementEntry(
      index,
      entry,
      user.id,
      scoped,
      ingestTokenId,
      storableZones,
      { tz: dayTotalTz, now: batchNow },
    );
    if ("row" in prepared) batch.prepared.push(prepared);
    else batch.results[index] = prepared;
  }
  return batch;
}

/**
 * The per-entry zones of this batch the server can store: a well-formed IANA
 * name the runtime knows AND the database's tz data knows, because the SQL
 * readers read a row's wall clock `AT TIME ZONE` its zone. One query for the
 * distinct names of the batch; usually one or two.
 */
async function resolveStorableZones(
  entries: readonly BatchIngestEntry[],
): Promise<Set<string>> {
  const named = new Set<string>();
  for (const e of entries) {
    if (e.timeZone !== undefined && isStorableTimeZone(e.timeZone)) {
      named.add(e.timeZone);
    }
  }
  return zonesKnownToPostgres(prisma, [...named]);
}

/** Validate one hourly sum and set it aside, or record why it is refused. */
async function prepareHourEntry(
  batch: PreparedBatch,
  args: {
    index: number;
    entry: BatchIngestEntry;
    hourId: HourBucketId;
    user: BatchIngestInput["user"];
    scoped: boolean;
    batchNow: Date;
  },
): Promise<void> {
  const { index, entry, hourId, user, scoped, batchNow } = args;
  const skip = (reason: string) => {
    batch.results[index] = { index, status: "skipped", reason };
  };
  // The profile has no source dimension and is the phone's: a bridge or a
  // hand-entered row cannot post hours into it.
  if (scoped || (entry.source ?? "APPLE_HEALTH") !== "APPLE_HEALTH") {
    skip(HOUR_BUCKET_SKIP_REASONS.unsupportedType);
    return;
  }
  batch.accountTz ??= await resolveStoredTimezone(user.timezone);
  const startDate = new Date(entry.startDate);
  const verdict = classifyHourBucket(
    hourId,
    startDate,
    batch.accountTz,
    batchNow,
  );
  if (!verdict.ok) {
    skip(verdict.reason);
    return;
  }
  if (!isPlausibleEntryInstant(startDate)) {
    skip("implausible_timestamp");
    return;
  }
  const hourMapped = mapAppleHealthEntry({
    hkIdentifier: entry.hkIdentifier,
    value: entry.value,
    unit: entry.unit,
    startDate: entry.startDate,
    endDate: entry.endDate,
  });
  if (!hourMapped || hourMapped.type !== verdict.type) {
    // The entry's identifier must be the one its id names.
    skip(
      hourMapped
        ? HOUR_BUCKET_SKIP_REASONS.unsupportedType
        : "unmappable_identifier",
    );
    return;
  }
  if (
    hourMapped.value < 0 ||
    validateMeasurementRange(hourMapped.type, hourMapped.value) !== null
  ) {
    batch.results[index] = outOfRangeResult(
      index,
      hourMapped.type,
      hourMapped.value,
    );
    return;
  }
  batch.hourWrites.push({
    index,
    type: verdict.type,
    hkIdentifier: hourId.hkIdentifier,
    dateKey: hourId.dateKey,
    hour: hourId.hour,
    value: hourMapped.value,
    startMs: startDate.getTime(),
  });
}

/** Map one entry to its measurement row, or to the refusal that keeps it out. */
function prepareMeasurementEntry(
  index: number,
  entry: BatchIngestEntry,
  userId: string,
  scoped: boolean,
  ingestTokenId: string | null,
  storableZones: ReadonlySet<string>,
  dayTotal: { tz: string | undefined; now: Date },
): PreparedEntry | EntryResult {
  const mapped = mapAppleHealthEntry({
    hkIdentifier: entry.hkIdentifier,
    value: entry.value,
    unit: entry.unit,
    startDate: entry.startDate,
    endDate: entry.endDate,
    sleepStage: entry.sleepStage,
    categoryValue: entry.categoryValue,
    valueMin: entry.valueMin,
    valueMax: entry.valueMax,
  });

  if (!mapped) {
    return {
      index,
      status: "skipped",
      reason: "unmappable_identifier",
    };
  }

  // Plausibility-range guard. We tolerate "out of plausible range"
  // by skipping rather than failing the batch — a single bogus
  // sensor reading shouldn't poison an otherwise clean ingest.
  const rangeError = validateMeasurementRange(mapped.type, mapped.value);
  if (rangeError !== null) {
    return outOfRangeResult(index, mapped.type, mapped.value);
  }

  // Time-plausibility guard, the bound the single-entry twin already applies
  // through `validateEntryInstant` on `createMeasurementSchema.measuredAt`.
  // Without it a future-dated row permanently won "latest reading" on every
  // dashboard and poisoned the rollup buckets and the canonical picker. The
  // past floor stays at 1900 (no `maxAgeMs`) because a historical Apple
  // Health backfill is a legitimate, expected shape on this route; only the
  // future side is a bug. Skipped per entry, like the range guard above.
  const timeZone =
    entry.timeZone !== undefined && storableZones.has(entry.timeZone)
      ? entry.timeZone
      : null;
  const named = entry.externalId.match(DAY_TOTAL_ID_RE)?.[1];
  // A day total names its day in the id. A date that is not on the calendar
  // (`9999-99-99`, `2026-02-30`) either throws in `localDayWindow` or rolls
  // over to another day than the one the SQL contest reads from the id, so
  // the entry is refused here instead of failing or misplacing it.
  if (named !== undefined && !isCalendarDateKey(named)) {
    return { index, status: "skipped", reason: "malformed_day_total_id" };
  }
  const tz = timeZone ?? dayTotal.tz;
  const measuredAt =
    scoped && named && tz && CUMULATIVE_HK_TYPES.has(mapped.type)
      ? dayTotalInstant(mapped.takenAt, named, tz, dayTotal.now)
      : intervalReadingTime(
          mapped.type,
          entry.startDate,
          mapped.takenAt,
          dayTotal.now,
        );

  if (!isPlausibleEntryInstant(measuredAt)) {
    return {
      index,
      status: "skipped",
      reason: "implausible_timestamp",
    };
  }

  // The go-forward aggregated heart-rate wire contract (iOS #34). A
  // `stats:HKQuantityTypeIdentifierHeartRate:<10-min-ISO-Z>` row is the
  // 10-minute-average PULSE bucket; it rides the generic `stats:` overwrite
  // path so a within-bucket re-post (the running mean shifts) replaces the
  // value instead of duplicating. Reject a row that targets a bucket prefix
  // but carries a malformed suffix — a garbage suffix would mint an
  // un-overwriteable row the next re-post can't collapse onto. A well-formed
  // bucket (and every non-bucket `stats:` / per-sample `uuid` externalId)
  // passes through unchanged.
  if (
    targetsAggregatedBucket(entry.externalId) &&
    !isAggregatedBucketExternalId(entry.externalId)
  ) {
    return {
      index,
      status: "skipped",
      reason: "malformed_hr_bucket_id",
    };
  }

  // The per-bucket MIN / MAX are persisted ONLY on a well-formed 10-min
  // aggregated bucket row. A per-sample reading, a per-day cumulative
  // `stats:` total, or a manual entry never carries a spread, so we pin them
  // to null there even if a client mis-sends the fields — `value` stays the
  // single source of truth for those rows.
  //
  // The spread is validated the same way `value` is guarded (above): it
  // drives the DAY min/max band + the intraday envelope, so an out-of-range
  // or mis-ordered spread (a spurious `discreteMin` of 0, a sensor glitch)
  // would poison the aggregate exactly like a bogus `value` would. Persist
  // the spread ONLY when both extremes are present, in range, and correctly
  // ordered around `value`; otherwise drop to null and keep the trustworthy
  // average. Partial or invalid spread → avg-only, still valid.
  const isHrBucket = isAggregatedBucketExternalId(entry.externalId);
  const spreadValid =
    isHrBucket &&
    typeof mapped.valueMin === "number" &&
    typeof mapped.valueMax === "number" &&
    validateMeasurementRange(mapped.type, mapped.valueMin) === null &&
    validateMeasurementRange(mapped.type, mapped.valueMax) === null &&
    mapped.valueMin <= mapped.value &&
    mapped.value <= mapped.valueMax;
  const valueMin = spreadValid ? mapped.valueMin : null;
  const valueMax = spreadValid ? mapped.valueMax : null;

  const source = scoped ? EXTERNAL_SOURCE : (entry.source ?? "APPLE_HEALTH");

  return {
    index,
    entry,
    ...(named !== undefined && CUMULATIVE_HK_TYPES.has(mapped.type)
      ? {
          replaces: storedReplaces(
            entry.replaces,
            // Mapped once already with the entry's own value.
            (value) => mapAppleHealthEntry({ ...entry, value })!.value,
          ),
        }
      : {}),
    row: {
      userId,
      type: mapped.type,
      value: mapped.value,
      valueMin,
      valueMax,
      unit: mapped.unit,
      // Honour the per-entry source tag, defaulting to `APPLE_HEALTH` when
      // absent so legacy callers are unchanged.
      //
      // A scoped credential gets `EXTERNAL`, and can hold no other value: the
      // route refused any body that named one, so nothing asserted is being
      // discarded here. The value has to move with the credential rather
      // than with the route, because the route serves both the phone and a
      // third-party bridge. It also moves the dedup key to
      // `(userId, type, EXTERNAL, externalId)`, which is the isolated
      // namespace this source exists to give.
      source,
      // The token an EXTERNAL row came from (#1272); null for the phone.
      ingestTokenId,
      measuredAt,
      externalId: entry.externalId,
      ...sampleDetail(entry, source, mapped.type),
      // A `stats:` total carries when it was computed, and a write without
      // one clears it: the stored value then no longer has a known time.
      ...(isStatsExternalId(entry.externalId)
        ? {
            statsComputedAt:
              entry.computedAt === undefined
                ? null
                : sentComputedAt(entry.computedAt),
          }
        : {}),
      sleepStage: mapped.sleepStage ?? null,
      // Categorical events: the device's own verdict / severity for an EVENT
      // row; null for every continuous reading.
      rhythmClassification: mapped.rhythmClassification ?? null,
      // The iOS-supplied device-type, passed through to the row. Stays null
      // for builds that do not send it; the canonical picker treats null as
      // `unknown` so legacy ingest keeps working without a server-side
      // default.
      deviceType: entry.deviceType ?? null,
      // The reading's own zone, when the client sent one the server can read
      // (`storableZones`, resolved for the whole batch before this runs).
      timeZone,
    },
  };
}

/**
 * What a sample says about itself beyond its value: the app and device behind
 * it, how it came about, and a glucose reading's meal context.
 *
 * The origin belongs to one Apple Health sample. A `stats:` row sums several
 * apps, and a manual or bridged entry is its own origin, so those keep the
 * plain source version as before.
 *
 * `postprandial` is the stored POSTPRANDIAL. `preprandial` means "just before
 * a meal", which is not the fasting state the health score reads, so it is
 * stored without a context, as a Health Connect reading before a meal is.
 */
function sampleDetail(
  entry: BatchIngestEntry,
  source: Prisma.MeasurementCreateManyInput["source"],
  type: MeasurementType,
): Pick<
  Prisma.MeasurementCreateManyInput,
  "externalSourceVersion" | "recordingMethod" | "glucoseContext"
> {
  const isSample = !isStatsExternalId(entry.externalId);
  const relayed = isSample && source === "APPLE_HEALTH";
  return {
    externalSourceVersion: relayed
      ? buildAppleHealthOrigin({
          bundleId: entry.sourceBundleId,
          manufacturer: entry.deviceManufacturer,
          model: entry.deviceModel,
          productType: entry.externalSourceVersion,
        })
      : (entry.externalSourceVersion ?? null),
    ...(relayed && entry.recordingMethod
      ? { recordingMethod: entry.recordingMethod }
      : {}),
    ...(isSample &&
    type === "BLOOD_GLUCOSE" &&
    entry.glucoseMealTime === "postprandial"
      ? { glucoseContext: "POSTPRANDIAL" as const }
      : {}),
  };
}

/**
 * Where a token's whole-day total (`stats:<HK>:<YYYY-MM-DD>`) is stored: its
 * own instant when that falls on the day it names, else local noon of that
 * day (or now, while the day is still before noon).
 *
 * Two writers of a summed type compete for the day the id names
 * (`oneExternalWriterPerHourSql`), while every reader counts the row on the
 * local day of its `measuredAt`, in the row's zone or the account's. A day
 * statistic stamped at its exclusive end, the next local midnight, would win
 * the named day and be counted on the next one. Placing it inside the named
 * day keeps the two on one day, the way `drainDailyMean` anchors its rows.
 */
function dayTotalInstant(
  takenAt: Date,
  dateKey: string,
  tz: string,
  now: Date,
): Date {
  const { dayStart, dayEnd } = localDayWindow(dateKey, tz);
  if (takenAt >= dayStart && takenAt < dayEnd) return takenAt;
  const noon = canonicalDailyTimestamp(dateKey, tz);
  return now >= dayStart && now < noon ? now : noon;
}
