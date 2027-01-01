/**
 * The one insert for a dose no slot answers: an ad-hoc take, an extra dose, a
 * skip that found no slot.
 *
 * Such a row is anchored on its own instant (`scheduledFor = takenAt`, the
 * marker every reader uses to tell an ad-hoc row from a slot row). Since 0515
 * one live row holds an instant per medication, whoever wrote it, so an
 * ad-hoc dose recorded on the exact millisecond of a slot (a minute-precise
 * time picker on the 08:00 dose, an Apple Health event on the hour) collided
 * with that slot's row: 500 on the per-medication route, `duplicate` without
 * an id in bulk, a rollback and the same collision again on every Telegram
 * redelivery. The row moves forward to the first free millisecond instead,
 * both columns together, so the ad-hoc marker still holds and the slot keeps
 * its own row. A millisecond is below anything a reader shows.
 *
 * An extra dose on the minute of a planned one moves as well, whether or not a
 * row holds that dose: on its very instant it took the place of the open dose,
 * and a named take used to be stored like an extra one there. Alone, a plan
 * counted from the last dose takes every dose for its own.
 *
 * A take draws its stock in the same transaction.
 *
 * The free instant is probed before the insert, which also works inside an
 * interactive transaction, where a failed insert would abort the transaction.
 * Outside one, a writer that took the instant between the probe and the
 * insert is answered by probing again.
 *
 * `medication-ad-hoc-insert-guard.test.ts` holds every intake insert outside
 * the slot writers to this helper.
 */
import type { MedicationIntakeEvent, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { consumeForIntake } from "@/lib/medications/inventory/consumption";
import { planFactOfDose } from "@/lib/medications/scheduling/plan-line";
import { clockAt } from "@/lib/medications/scheduling/planned-doses";
import { retryLostRace } from "@/lib/medications/scheduling/slot-lock";
import { isP2002 } from "@/lib/prisma-errors";

type Client = Prisma.TransactionClient | typeof prisma;

export type AdHocIntakeData = Omit<
  Prisma.MedicationIntakeEventUncheckedCreateInput,
  "scheduledFor" | "takenAt"
> & {
  userId: string;
  medicationId: string;
  scheduledFor: Date;
  takenAt: Date | null;
};

/**
 * The slot a stored row is on, read off the row alone: none for a row on its
 * own instant (the ad-hoc marker, `scheduledFor = takenAt`), its
 * `scheduledFor` otherwise. For a row the caller did not just write; a
 * writer knows the slot it wrote onto.
 */
export function slotOfStoredRow(row: {
  scheduledFor: Date;
  takenAt: Date | null;
}): Date | null {
  return row.takenAt?.getTime() === row.scheduledFor.getTime()
    ? null
    : row.scheduledFor;
}

/** How far an ad-hoc row may move off its instant: a second. */
const MAX_SHIFT_MS = 1_000;
/** How often a race outside a transaction is probed again. */
const MAX_ATTEMPTS = 3;

type OwnInstant = Pick<
  AdHocIntakeData,
  "userId" | "medicationId" | "scheduledFor" | "takenAt" | "attributionSource"
>;

/**
 * The first instant at or after the dose's own no live row of the medication
 * holds, past the minute of a planned dose for an extra one. `exceptId` is the
 * row being edited.
 */
export async function freeInstant(
  client: Client,
  data: OwnInstant,
  exceptId?: string,
): Promise<number> {
  const at = data.scheduledFor.getTime();
  const held = await client.medicationIntakeEvent.findMany({
    where: {
      userId: data.userId,
      medicationId: data.medicationId,
      deletedAt: null,
      scheduledFor: { gte: new Date(at), lt: new Date(at + MAX_SHIFT_MS) },
      ...(exceptId && { id: { not: exceptId } }),
    },
    select: { scheduledFor: true },
  });
  const taken = new Set(held.map((r) => r.scheduledFor.getTime()));
  let free = (await isOnPlannedMinute(client, data)) ? at + 1 : at;
  while (taken.has(free)) free += 1;
  if (free >= at + MAX_SHIFT_MS) {
    throw new Error("No free instant for an ad-hoc intake within a second");
  }
  return free;
}

/** The plans with a dose at the clock time of `at`, and how many there are. */
export async function plansDueAt(
  client: Client,
  medicationId: string,
  at: Date,
) {
  const plans = await client.medicationSchedule.findMany({
    where: { medicationId },
    select: {
      scheduleType: true,
      rollingIntervalDays: true,
      timesOfDay: true,
      windowStart: true,
      medication: { select: { user: { select: { timezone: true } } } },
    },
  });
  const due = plans.filter(
    (plan) =>
      plan.scheduleType !== "PRN" &&
      (plan.timesOfDay.length > 0
        ? plan.timesOfDay
        : [plan.windowStart]
      ).includes(clockAt(at, plan.medication.user.timezone)),
  );
  return { due, all: plans.length };
}

/** Whether an extra dose stands on the minute of a planned one. */
async function isOnPlannedMinute(
  client: Client,
  data: OwnInstant,
): Promise<boolean> {
  if (
    data.attributionSource !== "USER_PIN" ||
    data.takenAt === null ||
    data.scheduledFor.getTime() % 60_000 !== 0
  ) {
    return false;
  }
  const { due, all } = await plansDueAt(
    client,
    data.medicationId,
    data.scheduledFor,
  );
  return due.some((plan) => plan.rollingIntervalDays === null || all > 1);
}

function atInstant(data: AdHocIntakeData, instant: number) {
  const shift = instant - data.scheduledFor.getTime();
  return {
    ...data,
    scheduledFor: new Date(instant),
    // The take moves with its anchor only while the two are one instant.
    takenAt:
      data.takenAt !== null &&
      data.takenAt.getTime() === data.scheduledFor.getTime()
        ? new Date(data.takenAt.getTime() + shift)
        : data.takenAt,
  };
}

async function insertWithStock(
  tx: Client,
  data: AdHocIntakeData,
  instant: number,
): Promise<MedicationIntakeEvent> {
  const dose = atInstant(data, instant);
  const row = await tx.medicationIntakeEvent.create({
    // Read off the instant the decision was made for, before it moved.
    data: {
      ...dose,
      ...(data.takenAt !== null &&
        planFactOfDose({ ...data, slot: data.takenAt })),
    },
  });
  if (dose.takenAt !== null && !dose.skipped) {
    await consumeForIntake({
      client: tx,
      userId: data.userId,
      medicationId: data.medicationId,
      eventId: row.id,
      intakeAt: dose.takenAt,
    });
  }
  return row;
}

/**
 * Insert the ad-hoc row on its own instant, or the next free millisecond.
 * Any other unique conflict (an idempotency key, an external id) is the
 * caller's to answer and is thrown unchanged.
 */
export async function createAdHocIntake(
  client: Client,
  data: AdHocIntakeData,
): Promise<MedicationIntakeEvent> {
  if (client !== prisma) {
    return insertWithStock(client, data, await freeInstant(client, data));
  }
  for (let attempt = 1; ; attempt += 1) {
    const instant = await freeInstant(client, data);
    try {
      return await retryLostRace(() =>
        prisma.$transaction((tx) => insertWithStock(tx, data, instant)),
      );
    } catch (err) {
      if (!isP2002(err) || attempt >= MAX_ATTEMPTS) throw err;
      // Retry only when a row took the instant meanwhile; any other unique
      // conflict finds the same instant free again and is thrown.
      if ((await freeInstant(client, data)) === instant) throw err;
    }
  }
}

/**
 * The live row an external dose record (`externalId`, an Apple Health dose
 * event) naming `instant` may converge onto: the slot's row, never a row that
 * records another external dose. Two dose events logged for the same minute
 * are two doses; converging the second onto the first overwrote it last-write-
 * wins, and the first existed nowhere until the next sync posted it again.
 */
export async function findRowForExternalDoseAt(input: {
  userId: string;
  medicationId: string;
  instant: Date;
  externalId: string | null;
}): Promise<{ id: string; takenAt: Date | null } | null> {
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: {
      userId: input.userId,
      medicationId: input.medicationId,
      scheduledFor: input.instant,
      deletedAt: null,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, takenAt: true, externalId: true },
  });
  const row = rows.find(
    (r) =>
      input.externalId === null ||
      r.takenAt === null ||
      r.externalId === null ||
      r.externalId === input.externalId,
  );
  return row ?? null;
}
