/**
 * The home blood pressure weeks a doctor report shows, each with the
 * medicines of exactly those seven days.
 *
 * It rides the two blood-pressure leaves and has no switch of its own: both
 * halves have to be selected, because every figure pairs them. The medicines
 * need MEDICATION_LIST, their doses MEDICATION_COMPLIANCE, so a report that
 * withholds either never names it here. A week is always read whole, also
 * when the report's period starts in the middle of it.
 */
import { prisma } from "@/lib/db";
import {
  findReportIntakeEvents,
  findReportMedications,
  reportCompliance,
  reportLedgerDoses,
  reportPauseEras,
} from "@/lib/doctor-report/collect-medications";
import type { DoctorReportData } from "@/lib/doctor-report-types";
import { reportDoseHistory } from "@/lib/doctor-report/medications";
import { NBSP } from "@/lib/format/unit-join";
import type { ReportLeafId } from "@/lib/report-selection/catalogue";
import { dateOnlyKey, dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import { shiftDateKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";

import { readBpHomeWeeks } from "./read";
import { BP_WEEK_DAYS, bpWeekEndDay, type BpHomeWeekView } from "./rule";

type ReportWeek = NonNullable<DoctorReportData["bpHomeWeeks"]>[number];
type LeafGate = { admits: (leaf: ReportLeafId) => boolean };

/** What each medicine was in those seven days, and how much of it was taken. */
async function medicinesOf(
  userId: string,
  week: BpHomeWeekView,
  timezone: string,
  now: Date,
  withDoses: boolean,
): Promise<ReportWeek["medications"]> {
  const start = startOfLocalDayKey(week.startDay, week.timeZone);
  const weekEnd = new Date(
    startOfLocalDayKey(shiftDateKey(week.endDay, 1), week.timeZone).getTime() -
      1,
  );
  // A running week expects only the doses due so far.
  const end = now < weekEnd ? now : weekEnd;
  const window = {
    start,
    end,
    firstDay: dayKeyAsUtcMidnight(week.startDay),
    lastDay: dayKeyAsUtcMidnight(week.endDay),
    timeZone: week.timeZone,
  };
  const [found, intakes] = await Promise.all([
    findReportMedications(userId, window),
    findReportIntakeEvents(userId, start, end),
  ]);
  // Paused from before the week until after it: not a medicine of these seven
  // days, unless a dose says otherwise.
  const answered = new Set(
    intakes.filter((e) => e.takenAt || e.skipped).map((e) => e.medicationId),
  );
  const medications = found.filter(
    (m) =>
      answered.has(m.id) ||
      !reportPauseEras(m, week.timeZone).some(
        (era) =>
          era.pausedAt <= start &&
          (era.resumedAt === null || era.resumedAt >= end),
      ),
  );
  const doses = withDoses
    ? reportCompliance(
        medications,
        await reportLedgerDoses(userId, medications, intakes, start),
        timezone,
        start,
        end,
      )
    : {};
  return medications.map((m) => {
    // The dose in force at the week's end. Most medicines have no dose
    // history, and the row holds today's dose: that is the week's only while
    // nothing on the row has changed since. Otherwise none is printed rather
    // than one the averages were not measured on.
    const change = reportDoseHistory(m, week.timeZone).on(week.endDay);
    const tally = doses[m.id];
    const planned = tally ? tally.taken + tally.missed + tally.skipped : 0;
    const asNeededTaken =
      withDoses && m.asNeeded
        ? intakes.filter((e) => e.medicationId === m.id && e.takenAt).length
        : null;
    return {
      name: m.name,
      dose: change
        ? `${change.doseValue}${NBSP}${change.doseUnit}`
        : m.updatedAt <= end
          ? m.dose
          : null,
      ...(tally && planned > 0
        ? { taken: tally.taken, planned }
        : asNeededTaken !== null
          ? { taken: asNeededTaken }
          : {}),
    };
  });
}

export async function loadBpHomeWeekReport(
  userId: string,
  window: { firstDay: Date; lastDay: Date; timeZone: string },
  gate: LeafGate,
  now: Date = new Date(),
): Promise<DoctorReportData["bpHomeWeeks"]> {
  if (
    !gate.admits("BLOOD_PRESSURE_SYS") ||
    !gate.admits("BLOOD_PRESSURE_DIA")
  ) {
    return null;
  }
  const firstKey = dateOnlyKey(window.firstDay);
  const rows = await prisma.bpHomeWeek.findMany({
    where: {
      userId,
      cancelledAt: null,
      startDay: {
        gte: dayKeyAsUtcMidnight(shiftDateKey(firstKey, 1 - BP_WEEK_DAYS)),
        lte: window.lastDay,
      },
    },
    orderBy: [{ startDay: "desc" }, { createdAt: "desc" }, { id: "desc" }],
  });
  const touching = rows.filter(
    (row) =>
      bpWeekEndDay({
        startDay: dateOnlyKey(row.startDay),
        plannedDays: row.plannedDays,
      }) >= firstKey,
  );
  if (touching.length === 0) return null;
  const weeks = await readBpHomeWeeks(userId, touching, now);
  const withMedicines = gate.admits("MEDICATION_LIST");
  const withDoses = withMedicines && gate.admits("MEDICATION_COMPLIANCE");
  const out: ReportWeek[] = [];
  for (const week of weeks) {
    out.push({
      startDay: week.startDay,
      endDay: week.endDay,
      timeZone: week.timeZone,
      status: week.status,
      progress: week.progress,
      summary: week.summary,
      medications: withMedicines
        ? await medicinesOf(userId, week, window.timeZone, now, withDoses)
        : [],
    });
  }
  return out;
}
