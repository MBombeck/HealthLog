/**
 * The recorded doses `rolling-plans.ts` reads: every take and skip of a
 * medication with a plan counted from the last dose beside another one. Any
 * other medication costs no row.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import type { RecurrenceContext } from "@/lib/medications/scheduling/recurrence";
import type { RollingPlans } from "@/lib/medications/scheduling/rolling-plan-takes";
import {
  mixesRollingPlans,
  rollingPlansOf,
  type PlanRow,
} from "@/lib/medications/scheduling/rolling-plans";
import { placesPlansSince } from "@/lib/medications/scheduling/rolling-plans-recent";
import type { ScheduleRevisionLike } from "@/lib/medications/scheduling/schedule-eras";
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
  type WorkerMedicationRow,
  type WorkerScheduleRow,
} from "@/lib/medications/scheduling/worker-helpers";

type RowClient = Pick<PrismaClient, "medicationIntakeEvent">;

type MixableMedication = Parameters<typeof mixesRollingPlans>[0] & {
  id: string;
};

/**
 * The answered doses of each medication the rule applies to, by its id. A
 * reader that looks no further back than `recent.since` gets those that settle
 * its plans from there on (`rolling-plans-recent.ts`), or all.
 */
export async function loadPlanRows(
  client: RowClient,
  userId: string,
  medications: readonly MixableMedication[],
  recent?: { since: Date; userTz: string },
): Promise<Map<string, PlanRow[]>> {
  const mixed = medications.filter(mixesRollingPlans);
  if (!recent) return loadAnswers(client, userId, mixed);
  const { since, userTz: timeZone } = recent;
  const from = new Date(since.getTime() - SETTLING_DAYS * DAY_MS);
  const out = await loadAnswers(client, userId, mixed, { from });
  const unsettled = mixed.filter(
    (m) =>
      !placesPlansSince({
        schedules: m.schedules.map((s) =>
          buildCanonicalSchedule(s as WorkerScheduleRow),
        ),
        revisions: m.scheduleRevisions as ScheduleRevisionLike[] | undefined,
        rows: out.get(m.id) ?? [],
        timeZone,
        from,
        since,
      }),
  );
  const whole = await loadAnswers(client, userId, unsettled);
  return new Map([...out, ...whole]);
}

/** Long enough for a few doses of a monthly plan. */
const SETTLING_DAYS = 120;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Every answered dose, but for the rows `without`, or those since `from`. */
export async function loadAnswers(
  client: RowClient,
  userId: string,
  medications: readonly MixableMedication[],
  { without, from }: { without?: readonly string[]; from?: Date } = {},
): Promise<Map<string, PlanRow[]>> {
  const ids = medications.filter(mixesRollingPlans).map((m) => m.id);
  if (ids.length === 0) return new Map();
  const rows = await client.medicationIntakeEvent.findMany({
    where: {
      userId,
      medicationId: { in: ids },
      deletedAt: null,
      ...(without && { id: { notIn: [...without] } }),
      OR: [{ takenAt: { not: null } }, { skipped: true }],
      ...(from && {
        AND: {
          OR: [{ scheduledFor: { gte: from } }, { takenAt: { gte: from } }],
        },
      }),
    },
    orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
    select: {
      medicationId: true,
      scheduledFor: true,
      takenAt: true,
      skipped: true,
      autoMissed: true,
      attributionSource: true,
      updatedAt: true,
      externalId: true,
    },
  });
  const out = new Map<string, PlanRow[]>(ids.map((id) => [id, []]));
  for (const row of rows) out.get(row.medicationId)?.push(row);
  return out;
}

interface PlannedMedication extends WorkerMedicationRow {
  schedules: readonly WorkerScheduleRow[];
}

/** The plans of one medication from its rows; undefined without any. */
export function plansOfRows(
  medication: PlannedMedication & {
    scheduleRevisions?: readonly ScheduleRevisionLike[];
  },
  userTz: string,
  rows: readonly PlanRow[] | undefined,
  until?: Date,
): RollingPlans | undefined {
  if (!rows) return undefined;
  const ctx: RecurrenceContext = buildRecurrenceContext({
    medication: { ...medication, rollingPlans: undefined },
    userTz,
    lastIntakeAt: null,
  });
  return rollingPlansOf({
    schedules: medication.schedules.map(buildCanonicalSchedule),
    revisions: medication.scheduleRevisions,
    ctx,
    rows,
    until,
  });
}

/** Whether a take at `at` would be one of the plans counted from the last. */
export function isTakeOfRollingPlan(
  medication: Parameters<typeof plansOfRows>[0],
  userTz: string,
  rows: readonly PlanRow[],
  at: Date,
): boolean {
  const take = { scheduledFor: at, takenAt: at, skipped: false };
  const plans = plansOfRows(medication, userTz, [...rows, take]);
  return [...(plans?.values() ?? [])].some((p) => p.takes.includes(at));
}

/** The medication with the plans its rows give, as of `until`. */
export async function withPlans<
  M extends PlannedMedication & {
    scheduleRevisions?: readonly ScheduleRevisionLike[];
  },
>(
  input: { client: RowClient; userId: string; userTz: string; until?: Date },
  medication: M,
): Promise<
  M & { rollingPlans: RollingPlans | undefined; planRows?: readonly PlanRow[] }
> {
  const rows = await loadPlanRows(input.client, input.userId, [medication]);
  const own = rows.get(medication.id);
  return {
    ...medication,
    rollingPlans: plansOfRows(medication, input.userTz, own, input.until),
    planRows: own,
  };
}

/** The plans by medication id, for a reader that did not read the old ones. */
export async function loadRollingPlans(
  client: RowClient & Pick<PrismaClient, "medicationScheduleRevision">,
  input: {
    userId: string;
    userTz: string;
    medications: readonly PlannedMedication[];
    since: Date;
  },
): Promise<Map<string, RollingPlans>> {
  const { userId, userTz } = input;
  const out = new Map<string, RollingPlans>();
  const rolling = input.medications.filter((m) =>
    m.schedules.some((s) => s.rollingIntervalDays !== null),
  );
  if (rolling.length === 0) return out;
  const revisions = await client.medicationScheduleRevision.findMany({
    where: {
      medicationId: { in: rolling.map((m) => m.id) },
      supersededByRevisionId: null,
    },
    select: {
      id: true,
      medicationId: true,
      validFrom: true,
      validUntil: true,
      payload: true,
      supersededByRevisionId: true,
    },
  });
  const medications = rolling.map((m) => ({
    ...m,
    scheduleRevisions: revisions.filter((r) => r.medicationId === m.id),
  }));
  const { since } = input;
  const rows = await loadPlanRows(client, userId, medications, {
    since,
    userTz,
  });
  for (const m of medications) {
    const plans = plansOfRows(m, userTz, rows.get(m.id));
    if (plans) out.set(m.id, plans);
  }
  return out;
}
