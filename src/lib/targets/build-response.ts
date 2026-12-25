/**
 * `GET /api/insights/targets` response builder.
 *
 * Owns the bounded repository fan-out and public response composition. Pure
 * section builders live beside this module so timezone, classification, and
 * ordering rules can be tested without the route or database shell. The route
 * remains auth → `cachedSwr(buildTargetsResponse)` → `apiSuccess`.
 *
 * Every per-day bucket key resolves against the user's display timezone
 * (`userDayKey`) so streaks, "last met goal", and the consistency strip
 * are read in the user's own calendar.
 */
import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import {
  COURSES_COMPLIANCE_SELECT,
  SCHEDULE_COMPLIANCE_SELECT,
} from "@/lib/analytics/compliance";
import { ageInYears } from "@/lib/tz/date-only";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { DEFAULT_TIMEZONE } from "@/lib/tz/resolver";
import pLimit from "p-limit";
import type { MeasurementType } from "@/generated/prisma/client";
import {
  resolveBpTargetOverride,
  resolvePulseTargetOverride,
  type ThresholdOverridesJson,
} from "@/lib/analytics/effective-range";
import { resolveGlucoseUnit } from "@/lib/glucose";
import { toProfileSex } from "@/lib/profile/sex";
import {
  ensureUserMoodRollupsFresh,
  readMoodDayRollups,
} from "@/lib/rollups/mood-rollups";
import { foldMoodEntriesToDays } from "@/lib/rollups/mood-day-fold";
import { readRestingPulseProxy } from "@/lib/analytics/resting-pulse-read";
import {
  readWindowMeans,
  type WindowMeans,
} from "@/lib/analytics/window-means";
import { readCanonicalCumulativeDayTotals } from "@/lib/measurements/cumulative-day-totals";
import { readLatestCanonical } from "@/lib/measurements/latest-canonical";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { narrowToSourceLadder } from "@/lib/measurements/newest-per-type";
import { roundTo } from "@/lib/stats/central";
import { summarizeSleepNights } from "@/lib/analytics/sleep-night";
import { SLEEP_STAGE_ROW_SELECT } from "@/lib/sleep/stage-row-select";
import { buildGlucoseTargets } from "./glucose-builder";
import { readGlucoseTargetSummaries } from "./glucose-read";
import { buildMedicationTarget } from "./medication-builder";
import { buildMoodTargets } from "./mood-builder";
import { buildSleepTarget } from "./sleep-builder";
import { buildTargetPageSummary } from "./summary-builder";
import { buildVitalTargets } from "./vitals-builder";
import { weightTargetFor } from "@/lib/cycle/pregnancy-context";
import type { TargetItem, TargetMoodRollup, TargetValueByType } from "./types";
import {
  resolveTrendVerdict,
  trendSentimentOfTrend,
  type TrendVerdictContext,
} from "./trend-verdict";

import type { User } from "@/generated/prisma/client";
import { TRACKED_INTAKE_WHERE } from "@/lib/medications/intake-tracking";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

/**
 * The authenticated-user shape the builder reads directly. The profile
 * fields (height / dob / gender / glucose unit / thresholds) are re-read
 * from the DB inside the builder, so the handler only threads id + tz.
 */
export type AuthedUser = Pick<User, "id" | "timezone">;

/**
 * `/api/insights/targets` body. Wrapped in `cachedSwr` by the route so the
 * cold multi-query walk is paid once per 60 s window; writes hard-evict the
 * bucket so user actions reflect on the next read.
 */
/** The rows the cards draw, with the columns the ladder pick reads. */
const RECENT_ROW_SELECT = {
  type: true,
  value: true,
  measuredAt: true,
  source: true,
  deviceType: true,
  ingestTokenId: true,
  externalId: true,
  timeZone: true,
} as const;

export async function buildTargetsResponse(user: AuthedUser) {
  const userId = user.id;
  const timezone = user.timezone ?? DEFAULT_TIMEZONE;
  const queryNow = new Date();
  const types: MeasurementType[] = [
    "WEIGHT",
    "BLOOD_PRESSURE_SYS",
    "BLOOD_PRESSURE_DIA",
    "PULSE",
    "RESTING_HEART_RATE",
    "BODY_FAT",
    "ACTIVITY_STEPS",
  ];
  // Heart rate alone is streamed: its thirty days reach the resting-pulse card
  // as one point per day, folded in SQL below; other vitals are read as rows.
  const recentTypes = types.filter((type) => type !== "PULSE");
  const thirtyDaysAgo = new Date(queryNow.getTime() - 30 * 24 * 60 * 60 * 1000);
  const oneYearAgo = new Date(queryNow.getTime() - 365 * 24 * 60 * 60 * 1000);
  const moodSince = new Date(
    queryNow.getTime() - 5 * 365 * 24 * 60 * 60 * 1000,
  );

  fireAndForget(() => ensureUserMoodRollupsFresh(userId), {
    action: "rollups.mood.refresh",
  });

  // Independent reads share one bounded fan-out; the medication event read
  // stays chained to its medication list inside one concurrency slot.
  const limit = pLimit(4);
  const [
    dbUser,
    recentRows,
    latestEverByType,
    sleepStageRows,
    medicationBundle,
    moodRollups,
    latestMoodEntry,
    glucoseSummaries,
    restingPulseProxy,
    windowMeans,
    stepDays,
  ] = await Promise.all([
    limit(() =>
      prisma.user.findUnique({
        where: { id: userId },
        select: {
          heightCm: true,
          dateOfBirth: true,
          managedProfileAt: true,
          gender: true,
          glucoseUnit: true,
          hasDiabetes: true,
          thresholdsJson: true,
          sourcePriorityJson: true,
        },
      }),
    ),
    limit(() =>
      prisma.measurement.findMany({
        where: {
          userId,
          // Steps are read as day totals below, not as rows.
          type: { in: recentTypes.filter((t) => t !== "ACTIVITY_STEPS") },
          measuredAt: { gte: thirtyDaysAgo },
          deletedAt: null,
        },
        orderBy: { measuredAt: "desc" },
        select: RECENT_ROW_SELECT,
      }),
    ),
    // The headline of each card is the dashboard tile's (`readLatestCanonical`):
    // of the latest day, the reading of the source the ladder puts first.
    limit(() => readHeadlines(userId, oneYearAgo, types)),
    limit(() =>
      prisma.measurement.findMany({
        where: {
          userId,
          type: "SLEEP_DURATION",
          measuredAt: { gte: thirtyDaysAgo },
          deletedAt: null,
        },
        orderBy: { measuredAt: "asc" },
        select: SLEEP_STAGE_ROW_SELECT,
      }),
    ),
    limit(async () => {
      const activeMedications = await prisma.medication.findMany({
        where: {
          userId,
          active: true,
          asNeeded: false,
          ...TRACKED_INTAKE_WHERE,
        },
        include: {
          schedules: { select: SCHEDULE_COMPLIANCE_SELECT },
          scheduleRevisions: { orderBy: [{ validFrom: "asc" }, { id: "asc" }] },
          pauseEras: { select: { pausedAt: true, resumedAt: true } },
          // v1.40 (#1024) — the courses, so a gap between two expects nothing.
          courses: COURSES_COMPLIANCE_SELECT,
        },
        orderBy: [{ name: "asc" }, { id: "asc" }],
      });
      if (activeMedications.length === 0) {
        return { activeMedications, intakeEvents: [] };
      }
      const intakeEvents = await prisma.medicationIntakeEvent.findMany({
        where: {
          userId,
          deletedAt: null,
          medicationId: {
            in: activeMedications.map((medication) => medication.id),
          },
          scheduledFor: { gte: thirtyDaysAgo },
        },
        orderBy: [{ scheduledFor: "desc" }, { id: "desc" }],
        select: {
          medicationId: true,
          takenAt: true,
          skipped: true,
          scheduledFor: true,
        },
      });
      return { activeMedications, intakeEvents };
    }),
    limit(() => readMoodDayRollups(userId, moodSince)),
    limit(() =>
      prisma.moodEntry.findFirst({
        where: { userId, deletedAt: null },
        orderBy: { moodLoggedAt: "desc" },
        select: { score: true, moodLoggedAt: true },
      }),
    ),
    // A sensor reporting every five minutes writes 105 000 glucose readings
    // a year. The cards need the newest per meal context and the last thirty
    // days per local day, so both fold in SQL.
    limit(() =>
      readGlucoseTargetSummaries({
        userId,
        since: oneYearAgo,
        recentSince: thirtyDaysAgo,
        timeZone: timezone,
      }),
    ),
    limit(() =>
      readRestingPulseProxy({
        userId,
        since: thirtyDaysAgo,
        timeZone: timezone,
      }),
    ),
    // The verdict is placed with the value the dashboard tile places it
    // with: the seven-day mean, computed by the summary slice's own query,
    // so a target and its tile never disagree on which way a change counts.
    // The cards' thirty-day average is the tile's `avg30` from the same read.
    limit(() => readWindowMeans(userId)),
    limit(() => readStepDays(userId, timezone, queryNow)),
  ]);

  const moodDays =
    moodRollups.length === 0 && latestMoodEntry !== null
      ? await readMoodDaysLive(userId, moodSince)
      : moodRollups;

  const now = new Date();

  const age = ageInYears(dbUser?.dateOfBirth ?? null, timezone, now);
  const gender = toProfileSex(dbUser?.gender);
  const heightCm = dbUser?.heightCm ?? null;
  const { latestByType, average30ByType } = cardValues(
    types,
    recentTypes,
    latestEverByType,
    windowMeans,
  );
  // The cards' charts and trends read each day's ladder-winning source, so a
  // second device's readings never blend into the series.
  const recentMeasurements = narrowToSourceLadder(
    recentRows,
    dbUser?.sourcePriorityJson ?? null,
    timezone,
  );

  const framed = await weightTargetFor(prisma, userId, { ...dbUser, timezone });
  const vitalSection = buildVitalTargets({
    recentMeasurements,
    stepDays,
    restingPulseProxy,
    latestByType,
    average30ByType,
    heightCm,
    age,
    adultBands: age != null ? age >= 18 : dbUser?.managedProfileAt == null,
    pregnancy: framed.pregnancy,
    gender,
    timezone,
    now,
    // The weight card grades against the user's own target, none in a pregnancy.
    weightTargetOverride: framed.target,
    // The blood-pressure and resting-pulse cards likewise name the user's own
    // band; the BP chart zones come from the same range, so they agree.
    ...ownVitalTargets(dbUser, heightCm, timezone),
  });
  const sleepTarget = buildSleepTarget({
    sleepStageRows,
    timezone,
    sourcePriorityJson: dbUser?.sourcePriorityJson ?? null,
    now,
  });
  const pulseIndex = vitalSection.targets.findIndex(
    (target) => target.type === "PULSE",
  );
  const targets: TargetItem[] = [
    ...vitalSection.targets.slice(0, pulseIndex + 1),
    sleepTarget,
    ...vitalSection.targets.slice(pulseIndex + 1),
  ];

  const medicationTarget = buildMedicationTarget({
    activeMedications: medicationBundle.activeMedications,
    intakeEvents: medicationBundle.intakeEvents,
    timezone,
    now,
  });
  if (medicationTarget) targets.push(medicationTarget);

  targets.push(
    ...buildMoodTargets({
      moodDays,
      latestMoodEntry,
      timezone,
      now,
    }),
  );

  const glucoseUnit = resolveGlucoseUnit(dbUser?.glucoseUnit ?? null);
  targets.push(
    ...buildGlucoseTargets({
      summaries: glucoseSummaries,
      profile: {
        heightCm,
        dateOfBirth: dbUser?.dateOfBirth ?? null,
        gender: dbUser?.gender ?? null,
        glucoseUnit: dbUser?.glucoseUnit ?? null,
        hasDiabetes: dbUser?.hasDiabetes ?? false,
        thresholdsJson: (dbUser?.thresholdsJson ??
          null) as ThresholdOverridesJson | null,
      },
      timezone,
      now,
    }),
  );

  // v1.43 (ios #116 item 3) — every item carries which way its change
  // counts, judged with the same rule the dashboard tiles use.
  const verdictTargets = withTargetVerdicts(
    targets,
    {
      pregnancy: framed.pregnancy,
      profile: {
        heightCm,
        dateOfBirth: dbUser?.dateOfBirth ?? null,
        gender: dbUser?.gender ?? null,
      },
      thresholdsJson: dbUser?.thresholdsJson ?? null,
    },
    verdictSummaries(windowMeans, latestByType, {
      // Sleep the way the dashboard summarises it: per night, from the
      // same stage rows and source ladder.
      SLEEP_DURATION: summarizeSleepNights(
        sleepStageRows,
        timezone,
        dbUser?.sourcePriorityJson ?? null,
      ).summary,
    }),
  );
  targets.splice(0, targets.length, ...verdictTargets);

  const pageSummary = buildTargetPageSummary(targets);
  annotate({
    action: { name: "insights.targets" },
    meta: {
      targetCount: targets.length,
      targetsMetThisWeek: pageSummary.targetsMetThisWeek,
      streakHighlightMetric: pageSummary.streakHighlight?.metric ?? null,
    },
  });

  return {
    targets,
    pageSummary,
    bpDiastolic: {
      current: latestByType.BLOOD_PRESSURE_DIA ?? null,
      average30: average30ByType.BLOOD_PRESSURE_DIA ?? null,
      range: vitalSection.bpRange
        ? {
            min: vitalSection.bpRange.diaLow,
            max: vitalSection.bpRange.diaHigh,
          }
        : null,
    },
    profile: {
      heightCm,
      age,
      gender,
      glucoseUnit,
    },
  };
}

/** The user's own blood-pressure and resting-pulse bands, `null` when unset. */
function ownVitalTargets(
  dbUser: {
    dateOfBirth: Date | null;
    gender: string | null;
    thresholdsJson: unknown;
  } | null,
  heightCm: number | null,
  timezone: string,
) {
  const profile = {
    heightCm,
    dateOfBirth: dbUser?.dateOfBirth ?? null,
    gender: dbUser?.gender ?? null,
    timezone,
  };
  return {
    bpTargetOverride: resolveBpTargetOverride(profile, dbUser?.thresholdsJson),
    pulseTargetOverride: resolvePulseTargetOverride(
      profile,
      dbUser?.thresholdsJson,
    ),
  };
}

/**
 * The dashboard summary each target item's verdict is placed with: the key
 * its dashboard tile reads its direction under. Blood pressure is judged by
 * its systolic side, BMI by the weight it is derived from, and the resting
 * pulse by the resting heart rate where the account records one (the tile
 * shows that series then).
 */
/**
 * Rollup coverage fallback, an explicit repository read rather than
 * persistence hidden inside the pure mood section builder. It walks the
 * window the tier read covers and folds the entries into the rows the tier
 * would hold, so the cards read the same whichever path answered.
 */
async function readMoodDaysLive(
  userId: string,
  since: Date,
): Promise<TargetMoodRollup[]> {
  const entries = await prisma.moodEntry.findMany({
    where: { userId, deletedAt: null, moodLoggedAt: { gte: since } },
    orderBy: { moodLoggedAt: "asc" },
    select: { score: true, date: true },
  });
  return foldMoodEntriesToDays(entries);
}

function summaryKeysFor(type: string): string[] {
  switch (type) {
    case "BLOOD_PRESSURE":
      return ["BLOOD_PRESSURE_SYS"];
    case "BMI":
      return ["WEIGHT"];
    case "PULSE":
      return ["RESTING_HEART_RATE", "PULSE"];
    default:
      return [type];
  }
}

type VerdictSummaries = Readonly<
  Record<string, { avg7: number | null; latest: number | null } | undefined>
>;

/** The step totals of the thirty local days up to today. */
async function readStepDays(userId: string, timeZone: string, now: Date) {
  const today = userDayKey(now, timeZone);
  return readCanonicalCumulativeDayTotals({
    userId,
    type: "ACTIVITY_STEPS",
    timeZone,
    fromDateKey: shiftDateKey(today, -29),
    toDateKey: today,
    priorityJson: await loadUserSourcePriority(userId),
    now,
  });
}

/** Each card's headline, read as the dashboard tile reads it. */
async function readHeadlines(
  userId: string,
  since: Date,
  types: readonly MeasurementType[],
) {
  return readLatestCanonical(
    userId,
    await loadUserSourcePriority(userId),
    since,
    types,
  );
}

/**
 * Each card's `current` (the tile's headline) and `average30` (the tile's
 * thirty-day mean, at the cards' one decimal).
 */
function cardValues(
  types: readonly MeasurementType[],
  recentTypes: readonly MeasurementType[],
  headlines: ReadonlyArray<{ type: string; value: number }>,
  windowMeans: Readonly<Record<string, WindowMeans>>,
) {
  const latestByType: TargetValueByType = {};
  const average30ByType: TargetValueByType = {};
  for (const type of types) {
    latestByType[type] =
      headlines.find((row) => row.type === type)?.value ?? null;
  }
  for (const type of recentTypes) {
    const avg30 = windowMeans[type]?.avg30 ?? null;
    average30ByType[type] = avg30 === null ? null : roundTo(avg30, 1);
  }
  return { latestByType, average30ByType };
}

/**
 * The dashboard's `{ avg7, latest }` per type: the slice's seven-day mean,
 * and the newest reading where there is none in the last seven days.
 */
function verdictSummaries(
  windowMeans: Readonly<Record<string, WindowMeans>>,
  latestByType: TargetValueByType,
  folded: Readonly<
    Record<string, { avg7: number | null; latest: number | null }>
  >,
): VerdictSummaries {
  const out: Record<string, { avg7: number | null; latest: number | null }> =
    {};
  const types = new Set([
    ...Object.keys(windowMeans),
    ...Object.keys(latestByType),
  ]);
  for (const type of types) {
    out[type] = {
      avg7: windowMeans[type]?.avg7 ?? null,
      latest: latestByType[type as keyof TargetValueByType] ?? null,
    };
  }
  return { ...out, ...folded };
}

/**
 * The value a target's verdict is placed with, in the stored unit: the same
 * basis as the dashboard tile (`resolveSummaryVerdicts`), the seven-day mean
 * else the latest reading. Only when the account has no summary for the type
 * does the item's own value stand in (latest, else thirty-day average; sleep
 * is served in hours and stored in minutes).
 */
export function targetVerdictReference(
  item: Pick<TargetItem, "type" | "current" | "average30">,
  summaries: VerdictSummaries,
  weightItem: Pick<TargetItem, "current" | "average30"> | undefined,
): number | null {
  for (const key of summaryKeysFor(item.type)) {
    const summary = summaries[key];
    const value = summary ? (summary.avg7 ?? summary.latest) : null;
    if (value !== null && value !== undefined) return value;
  }
  const own =
    item.type === "BMI"
      ? weightItem
        ? (weightItem.current ?? weightItem.average30)
        : null
      : (item.current ?? item.average30);
  if (own === null) return null;
  return item.type === "SLEEP_DURATION" ? own * 60 : own;
}

/**
 * Lay the verdict over each target item, placed with the dashboard's basis
 * (`targetVerdictReference`).
 */
export function withTargetVerdicts(
  targets: readonly TargetItem[],
  ctx: Omit<TrendVerdictContext, "referenceValue">,
  summaries: VerdictSummaries,
): TargetItem[] {
  const weight = targets.find((item) => item.type === "WEIGHT");
  return targets.map((item) => {
    const direction = resolveTrendVerdict(item.type, {
      ...ctx,
      referenceValue: targetVerdictReference(item, summaries, weight),
    });
    return {
      ...item,
      direction,
      trendSentiment: trendSentimentOfTrend(item.trend, direction),
    };
  });
}
