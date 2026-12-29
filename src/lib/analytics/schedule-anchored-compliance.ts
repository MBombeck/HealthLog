/**
 * Taken of expected, per local day, over every active medication: the
 * dashboard's compliance chart, `GET /api/medications/intake?scope=compliance`
 * and the adherence storyline.
 *
 * Each day is the sum of the medications' own days on the dose ledger, the
 * rows the medication card and the history count. A dose that is not due yet,
 * a deliberate skip and a paused day are on neither side of the figure, and
 * an extra dose does not fill in for a missed one.
 */
import { prisma } from "@/lib/db";
import { dailyComplianceRatesFromLedger } from "@/lib/analytics/compliance/ledger";
import {
  DOSE_LEDGER_MEDICATION_INCLUDE,
  loadDoseLedgers,
} from "@/lib/medications/dose-state/ledger";
import { TRACKED_INTAKE_WHERE } from "@/lib/medications/intake-tracking";
import { shiftDateKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";
import { userDayKey } from "@/lib/tz/resolver";

export interface ScheduleAnchoredComplianceBucket {
  /** YYYY-MM-DD in the user's tz. */
  date: string;
  /** Doses that were due and are decided: taken plus missed. */
  scheduled: number;
  taken: number;
}

export async function buildScheduleAnchoredComplianceBuckets(
  userId: string,
  days: number,
  userTz: string,
  now: Date = new Date(),
): Promise<ScheduleAnchoredComplianceBucket[]> {
  const today = userDayKey(now, userTz);
  const buckets = new Map<string, ScheduleAnchoredComplianceBucket>();
  for (let back = days - 1; back >= 0; back--) {
    const date = shiftDateKey(today, -back);
    buckets.set(date, { date, scheduled: 0, taken: 0 });
  }

  const medications = await prisma.medication.findMany({
    where: { userId, active: true, ...TRACKED_INTAKE_WHERE },
    include: DOSE_LEDGER_MEDICATION_INCLUDE,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const from = startOfLocalDayKey(shiftDateKey(today, 1 - days), userTz);
  const ledgers = await loadDoseLedgers({
    userId,
    userTz,
    now,
    ledgers: medications.map((medication) => ({ medication, from, to: now })),
  });
  for (const { rows } of ledgers.values()) {
    // A dose recorded ahead of its time counts once that time has come, as
    // on the card.
    const due = rows.filter((row) => row.at <= now);
    for (const day of dailyComplianceRatesFromLedger(due, userTz)) {
      const bucket = buckets.get(userDayKey(day.date, userTz));
      if (!bucket) continue;
      bucket.scheduled += day.taken + day.missed;
      bucket.taken += day.taken;
    }
  }
  return [...buckets.values()];
}
