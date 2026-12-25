/**
 * The open questions the report opens with: those of the visit it is made for.
 *
 * The report or the share link names that visit (`encounterId`), and only its
 * questions print, whatever period the report covers. One that names no visit
 * prints none: the leaf says that questions are wanted, not whose. Guessing the
 * visit from the day handed one practice the questions meant for another, and
 * a share link, which lives for weeks, those of visits booked after it was
 * made. For the same reason the surfaces that replay a saved selection
 * (FHIR, MCP, the scheduled report) never carry them.
 *
 * The visit is PLANNED and its day has not passed. Its own leaf, so a
 * selection or a share link made before it existed never starts to carry what
 * the person wrote.
 */
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { DoctorReportData } from "@/lib/doctor-report-types";
import {
  ENCOUNTER_QUESTIONS_READ,
  readableQuestions,
} from "@/lib/encounters/questions";
import { userDayKey } from "@/lib/tz/format";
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

export async function loadVisitQuestions(
  userId: string,
  timezone: string,
  encounterId: string | null | undefined,
  now: Date = new Date(),
): Promise<DoctorReportData["visitQuestions"]> {
  if (!encounterId) return null;
  const visits = await prisma.encounter.findMany({
    where: {
      id: encounterId,
      deletedAt: null,
      ...visitsWithOpenQuestions(userId, timezone, now),
    },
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
