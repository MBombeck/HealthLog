/**
 * GET /api/insights/presence: which Insights pages have something to show.
 *
 * The tab strip on every Insights page gates its pills on this answer alone:
 * the reading count per measurement type, and whether the record has mood
 * entries, a scheduled medication, workouts, ECG recordings and something
 * due in preventive care. The dashboard's data-floored cards read the same
 * answer (`src/lib/data/shown.ts`). The counts are
 * the summaries slice's cell, after the record's module switches; mood and
 * medication mean what the overview means by them. A page flag whose page a
 * switched-off module hides (`src/lib/modules/surface.ts`) is false, and its
 * rows are not read. `records` (the report picker's sections), ECG,
 * preventive care and `scores` (whether each HealthLog score ever had a
 * value, the score pages' floor) are read whatever the module switches say;
 * the surfaces that read them carry their own module gate.
 *
 * No AI gate: every field is computed from the record. A read over the whole
 * record at read level, like the dashboard snapshot beside it: counts and
 * flags only, nothing a read grant over the record does not already see on
 * the dashboard. A delegate below MANAGE opens the dashboard, and its
 * data-floored cards need this answer to know which of them have data.
 */
import type { NextRequest } from "next/server";

import { apiError, apiSuccess } from "@/lib/api-response";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import { checkAnalyticsReadRateLimit } from "@/lib/rate-limit";
import { prisma } from "@/lib/db";
import { readSummariesSlice } from "@/lib/analytics/summaries-slice";
import { gateSummariesByModules } from "@/lib/dashboard/widget-modules";
import { visitsWithOpenQuestions } from "@/lib/doctor-report/visit-questions";
import { resolveModuleMap } from "@/lib/modules/gate";
import { isSurfaceVisible } from "@/lib/modules/surface";
import { TRACKED_INTAKE_WHERE } from "@/lib/medications/intake-tracking";
import { ownRecord } from "@/lib/own-key";
import { readPrimaryHrvMeasure } from "@/lib/measurements/hrv-measure-read";
import { hasDeviceRecoveryScore } from "@/lib/insights/recovery-empty-read";
import { readScorePresence } from "@/lib/insights/score-history";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import { NOT_MERGED_AWAY } from "@/lib/medications/merge/not-merged";

export const dynamic = "force-dynamic";

/** The overview's mood window: a mood pill needs an entry inside it. */
const MOOD_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;

/** How far ahead the dashboard's preventive-care card mentions a visit. */
const APPOINTMENT_HORIZON_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Which record sections hold an entry, for the report picker: a section
 * without one is not offered. One indexed `findFirst` each.
 */
async function readRecordPresence(userId: string) {
  const timezone = await resolveUserTimezone(userId);
  const live = { userId, deletedAt: null };
  const one = { select: { id: true } } as const;
  const [
    labs,
    imaging,
    medications,
    allergies,
    illness,
    symptoms,
    customMetric,
    seizures,
    visits,
    visitQuestions,
    surgeries,
    immunizations,
    familyHistory,
    cycle,
    mood,
  ] = await Promise.all([
    prisma.labResult.findFirst({ where: live, ...one }),
    prisma.imagingExam.findFirst({ where: { userId }, ...one }),
    prisma.medication.findFirst({
      where: { userId, ...NOT_MERGED_AWAY },
      ...one,
    }),
    prisma.allergy.findFirst({ where: live, ...one }),
    prisma.illnessEpisode.findFirst({ where: live, ...one }),
    prisma.symptomEvent.findFirst({ where: live, ...one }),
    prisma.customMetricEntry.findFirst({
      where: { ...live, metric: { deletedAt: null } },
      ...one,
    }),
    prisma.seizureEvent.findFirst({ where: { userId }, ...one }),
    prisma.encounter.findFirst({ where: live, ...one }),
    // The rule of the report itself: only these are ever printed.
    prisma.encounter.findFirst({
      where: {
        deletedAt: null,
        ...visitsWithOpenQuestions(userId, timezone, new Date()),
      },
      ...one,
    }),
    prisma.encounter.findFirst({
      where: { ...live, kind: "PROCEDURE", status: "DONE" },
      ...one,
    }),
    prisma.vaccinationRecord.findFirst({ where: live, ...one }),
    prisma.familyHistoryEntry.findFirst({ where: live, ...one }),
    prisma.cycleDayLog.findFirst({ where: live, ...one }),
    // Any entry, not only the overview's 90 days: a report can cover longer.
    prisma.moodEntry.findFirst({ where: live, ...one }),
  ]);
  return {
    labs: labs !== null,
    imaging: imaging !== null,
    medications: medications !== null,
    allergies: allergies !== null,
    illness: illness !== null,
    symptoms: symptoms !== null,
    customMetrics: customMetric !== null,
    seizures: seizures !== null,
    visits: visits !== null,
    visitQuestions: visitQuestions !== null,
    surgeries: surgeries !== null,
    immunizations: immunizations !== null,
    familyHistory: familyHistory !== null,
    cycle: cycle !== null,
    mood: mood !== null,
  };
}

export const GET = apiHandler(async (request: NextRequest) => {
  const { user } = await requireRecordAuth("read", "record");
  // The report picker's sections and the score pages' floor cost a dozen
  // reads the tab strip and the dashboard never use, so only `?detail=1`
  // asks for them.
  const detail = request.nextUrl.searchParams.get("detail") === "1";

  const rl = await checkAnalyticsReadRateLimit(user.id);
  if (!rl.allowed) {
    return apiError("Too many analytics requests. Please retry later.", 429);
  }

  const modules = await resolveModuleMap(user.id);
  const shows = (slug: string) =>
    isSurfaceVisible(`insights-page:${slug}`, modules);
  const userId = user.id;
  const now = new Date();
  const [
    slice,
    mood,
    medication,
    workout,
    ecg,
    deviceRecovery,
    hrvMeasure,
    reminder,
    appointment,
    records,
    scores,
  ] = await Promise.all([
    readSummariesSlice(userId, { serveStale: true }),
    shows("mood")
      ? prisma.moodEntry.findFirst({
          where: {
            userId,
            deletedAt: null,
            moodLoggedAt: { gte: new Date(Date.now() - MOOD_WINDOW_MS) },
          },
          select: { id: true },
        })
      : null,
    // A medication with no schedule, an as-needed one or one whose intake is
    // not tracked expects no dose, so the overview lists no rate for it.
    shows("medications")
      ? prisma.medication.findFirst({
          where: {
            userId,
            active: true,
            asNeeded: false,
            ...TRACKED_INTAKE_WHERE,
            schedules: { some: {} },
          },
          select: { id: true },
        })
      : null,
    shows("workouts")
      ? prisma.workout.findFirst({ where: { userId }, select: { id: true } })
      : null,
    prisma.ecgRecording.findFirst({
      where: { userId },
      select: { id: true },
    }),
    shows("recovery") ? hasDeviceRecoveryScore(userId) : false,
    readPrimaryHrvMeasure(userId),
    // The dashboard's preventive-care card: an enabled checkup reminder
    // (a booked visit's own reminder is not a checkup) or a planned visit
    // inside the card's horizon.
    prisma.measurementReminder.findFirst({
      where: {
        userId,
        deletedAt: null,
        enabled: true,
        origin: { not: "ENCOUNTER" },
      },
      select: { id: true },
    }),
    prisma.encounter.findFirst({
      where: {
        userId,
        deletedAt: null,
        status: "PLANNED",
        occurredAt: {
          gt: now,
          lte: new Date(now.getTime() + APPOINTMENT_HORIZON_MS),
        },
      },
      select: { id: true },
    }),
    detail ? readRecordPresence(userId) : null,
    detail ? readScorePresence(userId, { sleep: shows("sleep") }) : null,
  ]);

  const { summaries } = gateSummariesByModules(
    slice.summaries,
    slice.lastSeenByType,
    modules,
  );
  const metrics = ownRecord<{ count: number }>();
  for (const [type, summary] of Object.entries(summaries)) {
    if (summary.count > 0) metrics[type] = { count: summary.count };
  }

  annotate({
    action: { name: "insights.presence.read" },
    meta: { metrics: Object.keys(metrics).length },
  });

  return apiSuccess({
    metrics,
    hasMood: mood !== null,
    hasMedication: medication !== null,
    hasWorkouts: workout !== null,
    hasEcgRecordings: ecg !== null,
    hasDeviceRecovery: deviceRecovery,
    hasPreventiveCare: reminder !== null || appointment !== null,
    ...(records && scores ? { records, scores } : {}),
    hrvMeasure,
  });
});
