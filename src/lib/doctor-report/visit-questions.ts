/**
 * The open questions the report opens with: those of the visit it is made for.
 *
 * Two ways to name that visit. A report or a share link made for one carries
 * its id (`encounterId`), and then only that visit's questions print, whatever
 * period the report covers. Without an id it is the visit on the window's last
 * day, and two visits on that day both print. A window ending at midnight ends
 * the day before, and a share link without an end ends on the day it is
 * opened.
 *
 * Either way the visit is PLANNED and its day has not passed. A question of
 * any other visit stays out, because it was written for somebody else. Its own
 * leaf, so a selection or a share link made before it existed never starts to
 * carry what the person wrote.
 */
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { DoctorReportData } from "@/lib/doctor-report-types";
import {
  ENCOUNTER_QUESTIONS_READ,
  readableQuestions,
} from "@/lib/encounters/questions";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";

/**
 * The visits whose questions a report can print: planned, today or later. The
 * caller leaves out the deleted ones itself, where every analysis read does.
 */
export function visitsWithOpenQuestions(
  userId: string,
  timezone: string,
  now: Date,
) {
  return {
    userId,
    status: "PLANNED",
    occurredAt: {
      gte: startOfLocalDayKey(userDayKey(now, timezone), timezone),
    },
    questions: { some: { done: false } },
  } satisfies Prisma.EncounterWhereInput;
}

/** Whether `encounterId` is a live visit of this record. */
export async function isOwnVisit(
  userId: string,
  encounterId: string,
): Promise<boolean> {
  const visit = await prisma.encounter.findFirst({
    where: { id: encounterId, userId, deletedAt: null },
    select: { id: true },
  });
  return visit !== null;
}

/** The instants of the window's last day; one ending at midnight ended. */
function lastDayOf(end: Date, timezone: string) {
  const day = userDayKey(new Date(end.getTime() - 1), timezone);
  return {
    gte: startOfLocalDayKey(day, timezone),
    lt: startOfLocalDayKey(shiftDateKey(day, 1), timezone),
  };
}

export async function loadVisitQuestions(
  userId: string,
  end: Date,
  timezone: string,
  encounterId?: string | null,
  now: Date = new Date(),
): Promise<DoctorReportData["visitQuestions"]> {
  const visits = await prisma.encounter.findMany({
    where: {
      deletedAt: null,
      AND: [
        visitsWithOpenQuestions(userId, timezone, now),
        encounterId
          ? { id: encounterId }
          : { occurredAt: lastDayOf(end, timezone) },
      ],
    },
    orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
    select: {
      occurredAt: true,
      kind: true,
      practitioner: { select: { name: true } },
      questions: ENCOUNTER_QUESTIONS_READ,
    },
  });
  const groups = visits.flatMap((visit) => {
    const questions = readableQuestions(visit.questions)
      .filter((question) => !question.done)
      .map((question) => question.text);
    if (questions.length === 0) return [];
    return [
      {
        day: userDayKey(visit.occurredAt, timezone),
        occurredAt: visit.occurredAt.toISOString(),
        kind: visit.kind,
        practitionerName: visit.practitioner?.name ?? null,
        questions,
      },
    ];
  });
  return groups.length > 0 ? groups : null;
}
