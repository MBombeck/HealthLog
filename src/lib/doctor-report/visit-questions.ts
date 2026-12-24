/**
 * The open questions the report opens with: those of the visit it is made for.
 *
 * The visit is the PLANNED one on the window's last day, which is where both
 * the web and the app put the end of a report offered for a booked visit. A
 * question of any other visit in the window stays out, because it was written
 * for somebody else, and a day that has passed carries none. Its own leaf, so
 * a selection or a share link made before it existed never starts to carry
 * what the person wrote.
 */
import { prisma } from "@/lib/db";
import type { DoctorReportData } from "@/lib/doctor-report-types";
import {
  ENCOUNTER_QUESTIONS_READ,
  readableQuestions,
} from "@/lib/encounters/questions";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";

export async function loadVisitQuestions(
  userId: string,
  end: Date,
  timezone: string,
  now: Date = new Date(),
): Promise<DoctorReportData["visitQuestions"]> {
  const day = userDayKey(end, timezone);
  if (day < userDayKey(now, timezone)) return null;
  const visits = await prisma.encounter.findMany({
    where: {
      userId,
      deletedAt: null,
      status: "PLANNED",
      occurredAt: {
        gte: startOfLocalDayKey(day, timezone),
        lt: startOfLocalDayKey(shiftDateKey(day, 1), timezone),
      },
      questions: { some: { done: false } },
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
        day,
        occurredAt: visit.occurredAt.toISOString(),
        kind: visit.kind,
        practitionerName: visit.practitioner?.name ?? null,
        questions,
      },
    ];
  });
  return groups.length > 0 ? groups : null;
}
