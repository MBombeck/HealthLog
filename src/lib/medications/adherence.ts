/**
 * The adherence of a record's medications for every reader beside the card:
 * the overview, the assistant's features, the status texts and the alerts.
 * One medication read, one intake read and one ledger bundle per medication,
 * the same ones the card's payload is built from, so a pinned take, a paused
 * week or a dose the plan never asked for counts the same everywhere.
 */
import {
  buildComplianceMedicationContext,
  buildMedicationComplianceBundle,
  COMPLIANCE_EVENT_SELECT,
  COMPLIANCE_LEDGER_WINDOW_DAYS,
  COURSES_COMPLIANCE_SELECT,
  expectsDoses,
  lastNonSkippedTakenAt,
  SCHEDULE_COMPLIANCE_SELECT,
  tallyLedgerRows,
  type MedicationComplianceBundle,
} from "@/lib/analytics/compliance";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import {
  DOSE_LEDGER_MEDICATION_INCLUDE,
  loadDoseLedgers,
} from "@/lib/medications/dose-state/ledger";
import { TRACKED_INTAKE_WHERE } from "@/lib/medications/intake-tracking";
import { hadRollingPlan } from "@/lib/medications/scheduling/planned-doses";
import { mixesRollingPlans } from "@/lib/medications/scheduling/rolling-plans";

const DAY_MS = 24 * 60 * 60 * 1000;

/** What the ledger reads of a medication: plan, archived plans, pauses, courses. */
export const COMPLIANCE_MEDICATION_INCLUDE = {
  schedules: { select: SCHEDULE_COMPLIANCE_SELECT },
  scheduleRevisions: { orderBy: [{ validFrom: "asc" }, { id: "asc" }] },
  pauseEras: { select: { pausedAt: true, resumedAt: true } },
  courses: COURSES_COMPLIANCE_SELECT,
} satisfies Prisma.MedicationInclude;

export type DosedMedication = Prisma.MedicationGetPayload<{
  include: typeof COMPLIANCE_MEDICATION_INCLUDE;
}>;

export type ComplianceEvent = Prisma.MedicationIntakeEventGetPayload<{
  select: typeof COMPLIANCE_EVENT_SELECT;
}>;

/**
 * The active medications that expect doses, by name. As-needed ones, ones
 * with intake tracking off and ones without a plan have no adherence.
 */
export async function readDosedMedications(
  userId: string,
): Promise<DosedMedication[]> {
  const medications = await prisma.medication.findMany({
    where: { userId, active: true, asNeeded: false, ...TRACKED_INTAKE_WHERE },
    include: COMPLIANCE_MEDICATION_INCLUDE,
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  return medications.filter(expectsDoses);
}

export interface MedicationAdherence extends MedicationComplianceBundle {
  /** The intake rows the ledger was built from, oldest first. */
  events: ComplianceEvent[];
}

/**
 * The adherence of `medications`, by id. The intakes are read over the year
 * the streak runs on, or from `since` when that reaches further back.
 */
export async function readAdherence(input: {
  userId: string;
  userTz: string;
  now: Date;
  medications: readonly DosedMedication[];
  since?: Date;
}): Promise<Map<string, MedicationAdherence>> {
  const { userId, userTz, now, medications, since } = input;
  const out = new Map<string, MedicationAdherence>();
  if (medications.length === 0) return out;
  // One day more than the ledger, so its first slot has its row.
  const yearAgo = new Date(
    now.getTime() - (COMPLIANCE_LEDGER_WINDOW_DAYS + 1) * DAY_MS,
  );
  const events = await prisma.medicationIntakeEvent.findMany({
    where: {
      userId,
      deletedAt: null,
      medicationId: { in: medications.map((m) => m.id) },
      scheduledFor: { gte: since && since < yearAgo ? since : yearAgo },
    },
    orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
    select: COMPLIANCE_EVENT_SELECT,
  });
  const byMedication = Map.groupBy(events, (e) => e.medicationId);
  for (const medication of medications) {
    const own = byMedication.get(medication.id) ?? [];
    out.set(medication.id, {
      events: own,
      ...buildMedicationComplianceBundle(
        own,
        medication.schedules,
        buildComplianceMedicationContext(
          medication,
          lastNonSkippedTakenAt(own),
          userTz,
        ),
        now,
      ),
    });
  }
  return out;
}

/** The plans of an archived set a filter looks at; no one has more. */
const ARCHIVED_PLANS_READ = ["0", "1", "2", "3", "4", "5", "6", "7"];

/**
 * The intake rows of a window: the doses due in it, and of a rolling plan
 * also one due before it and taken in it. That plan's slot is the take, so
 * the card counts the dose on the day it was taken, also once the plan is
 * changed to fixed days: the ledger reads the dose by the plan it was taken on.
 */
export function dosesOfWindowWhere(
  from: Date,
  to?: Date,
): Prisma.MedicationIntakeEventWhereInput {
  return {
    OR: [
      { scheduledFor: { gte: from, lte: to } },
      {
        scheduledFor: { lt: from },
        takenAt: { gte: from, lte: to },
        medication: {
          OR: [
            { schedules: { some: { rollingIntervalDays: { not: null } } } },
            {
              scheduleRevisions: {
                some: {
                  supersededByRevisionId: null,
                  validUntil: { gte: from },
                  OR: ARCHIVED_PLANS_READ.map((index) => ({
                    payload: {
                      path: [index, "rollingIntervalDays"],
                      gt: 0,
                    },
                  })),
                },
              },
            },
          ],
        },
      },
    ],
  };
}

/**
 * The last take before `before` of each medication on a rolling plan. The plan
 * counts from it, so a reader of a shorter window needs it beside the
 * window's own rows: without it the first dose due inside the window is not
 * known. The ledger takes a row before the window for an anchor and counts it
 * nowhere. No read without such a plan.
 *
 * Beside another plan the last take is as a rule a dose of that one, and which
 * plan a take is of depends on those before it: every earlier answer is read.
 */
export async function readRollingAnchors(
  userId: string,
  medications: ReadonlyArray<{
    id: string;
    schedules: ReadonlyArray<{ rollingIntervalDays?: number | null }>;
    scheduleRevisions?: Parameters<
      typeof mixesRollingPlans
    >[0]["scheduleRevisions"];
  }>,
  before: Date,
): Promise<ComplianceEvent[]> {
  const [mixed, alone] = [true, false].map((mixes) =>
    medications
      .filter(
        (m) => mixesRollingPlans(m) === mixes && (mixes || hadRollingPlan(m)),
      )
      .map((m) => m.id),
  );
  const answers =
    mixed!.length === 0
      ? []
      : await prisma.medicationIntakeEvent.findMany({
          where: {
            userId,
            medicationId: { in: mixed },
            deletedAt: null,
            scheduledFor: { lt: before },
            OR: [{ takenAt: { lt: before } }, { takenAt: null, skipped: true }],
          },
          orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
          select: COMPLIANCE_EVENT_SELECT,
        });
  return [...answers, ...(await lastTakes(userId, alone!, before))];
}

async function lastTakes(
  userId: string,
  ids: string[],
  before: Date,
): Promise<ComplianceEvent[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.medicationIntakeEvent.groupBy({
    by: ["medicationId"],
    where: {
      userId,
      medicationId: { in: ids },
      deletedAt: null,
      skipped: false,
      scheduledFor: { lt: before },
      takenAt: { lt: before },
    },
    _max: { takenAt: true },
  });
  return rows.flatMap(({ medicationId, _max: { takenAt } }) =>
    takenAt
      ? [
          {
            medicationId,
            scheduledFor: takenAt,
            takenAt,
            skipped: false,
            autoMissed: false,
            attributionSource: "AUTO" as const,
            source: "API" as const,
            updatedAt: takenAt,
          },
        ]
      : [],
  );
}

/**
 * The decided doses of every medication over the trailing `days`, counted
 * together: the ledger's taken and missed, without the year a streak needs.
 */
export async function countRecentDoses(input: {
  userId: string;
  userTz: string;
  now: Date;
  days: number;
}): Promise<{ taken: number; missed: number }> {
  const { userId, userTz, now, days } = input;
  const medications = await prisma.medication.findMany({
    where: { userId, active: true, asNeeded: false, ...TRACKED_INTAKE_WHERE },
    include: DOSE_LEDGER_MEDICATION_INCLUDE,
    orderBy: { id: "asc" },
  });
  const from = new Date(now.getTime() - days * DAY_MS);
  const ledgers = await loadDoseLedgers({
    userId,
    userTz,
    now,
    ledgers: medications.map((medication) => ({ medication, from, to: now })),
  });
  const { taken, missed } = tallyLedgerRows(
    [...ledgers.values()].flatMap((ledger) => ledger.rows),
    { from, to: now },
  );
  return { taken, missed };
}
