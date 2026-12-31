/**
 * Take a merge back (#2247): the Apple Health medication returns with its own
 * plan, stock and note, and with its doses.
 *
 * - A dose that moved goes back to its original row. A correction made since
 *   goes with it, and a dose deleted since stays deleted.
 * - A dose both sides had is on both again, each with what it said.
 * - A dose the phone sent since the merge goes to the Apple Health
 *   medication, as it was sent.
 * - A dose recorded by the person since stays where they recorded it.
 *
 * Stock follows: what a returning dose drew stays drawn, what one that is
 * gone or was skipped had drawn goes back, and a dose that is new on the
 * Apple Health medication draws from its packs.
 */
import { Prisma } from "@/generated/prisma/client";
import { prisma, toJson } from "@/lib/db";
import {
  consumeForIntake,
  restoreForIntake,
} from "@/lib/medications/inventory/consumption";
import {
  outlivesHealth,
  takenInHealthLog,
} from "@/lib/medications/scheduling/dose-rule";
import type { MergeTx } from "./carry-doses";
import { handBack, parseHandedOver } from "./hand-over";
import {
  lockPair,
  MERGE_TX,
  MergeRefused,
  retryMergeRace,
  separableUntil,
} from "./merge";
import type { DoseRow } from "./plan-doses";

type MergeDose = Prisma.MedicationMergeDoseGetPayload<object>;

const REVIVE = {
  deletedAt: null,
  appleHealthDeletedAt: null,
  syncVersion: { increment: 1 },
} as const;

/** Free the ad-hoc instant a returning dose needs, by the millisecond. */
class FreeInstants {
  private readonly held: Set<number>;
  constructor(rows: readonly { scheduledFor: Date }[]) {
    this.held = new Set(rows.map((r) => r.scheduledFor.getTime()));
  }
  take(at: Date): Date {
    let instant = at.getTime();
    while (this.held.has(instant)) instant += 1;
    this.held.add(instant);
    return new Date(instant);
  }
}

interface Separation {
  userId: string;
  fromId: string;
  intoId: string;
  mergedAt: Date;
  doses: MergeDose[];
  /** Every row the merge names, live or not. */
  rows: Map<string, DoseRow>;
  /** Live rows of the medication that stays, by Apple Health id. */
  byExternalId: Map<string, DoseRow>;
}

async function loadSeparation(
  client: MergeTx,
  userId: string,
  fromId: string,
): Promise<Separation & { wasActive: boolean; handedOver: unknown }> {
  const merge = await client.medicationMerge.findFirst({
    where: { medicationId: fromId, userId },
    include: { doses: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
  });
  if (!merge || separableUntil(merge.mergedAt) <= new Date()) {
    throw new MergeRefused("notFound");
  }
  const { doses, intoId } = merge;
  const stored = await client.medicationIntakeEvent.findMany({
    where: { userId, medicationId: { in: [fromId, intoId] } },
    orderBy: { id: "asc" },
  });
  return {
    userId,
    fromId,
    intoId,
    mergedAt: merge.mergedAt,
    wasActive: merge.wasActive,
    handedOver: merge.handedOver,
    doses,
    rows: new Map(stored.map((row) => [row.id, row])),
    byExternalId: new Map(
      stored.flatMap((row) =>
        row.externalId && row.deletedAt === null && row.medicationId === intoId
          ? [[row.externalId, row] as const]
          : [],
      ),
    ),
  };
}

/** The live row on the medication that stays which carries the dose now. */
function carrierOf(s: Separation, dose: MergeDose): DoseRow | null {
  const row = s.rows.get(dose.doseId ?? "");
  if (row && row.deletedAt === null && row.medicationId === s.intoId) {
    return row;
  }
  return (dose.externalId && s.byExternalId.get(dose.externalId)) || null;
}

type Step =
  /**
   * The original comes back. `carrier` is the row that has the dose now, and
   * leaves unless `stays`; null when that row records another dose by now.
   */
  | {
      kind: "return";
      dose: MergeDose;
      original: DoseRow;
      carrier: DoseRow | null;
      stays: boolean;
    }
  /** Deleted since; the original stays deleted. */
  | {
      kind: "gone";
      dose: MergeDose;
      original: DoseRow;
      carrier: DoseRow | null;
    }
  /** Sent since the merge: a new row, `carrier` as above. */
  | {
      kind: "arrival";
      dose: MergeDose;
      carrier: DoseRow | null;
      stays: boolean;
    };

/** What happens to each dose; counted for the preview, then carried out. */
function planSeparation(s: Separation): Step[] {
  const steps: Step[] = [];
  /** Apple Health ids that go back on an original. */
  const returned = new Set<string | null>();
  for (const dose of s.doses) {
    const carrier = carrierOf(s, dose);
    // A dose without an id may have been given one by the phone since.
    const mine =
      carrier !== null &&
      (dose.externalId === null || carrier.externalId === dose.externalId);
    const original = s.rows.get(dose.originalId ?? "");
    if (dose.kind === "arrived") {
      // Deleted on the phone, or here: the dose is gone on both.
      if (dose.healthDeletedAt !== null) continue;
      if (carrier === null && dose.doseId !== null) continue;
      if (returned.has(dose.externalId)) continue;
      steps.push({
        kind: "arrival",
        dose,
        carrier: mine ? carrier : null,
        stays: carrier !== null && outlivesHealth(carrier),
      });
      continue;
    }
    if (!original) continue;
    if (dose.healthDeletedAt !== null || carrier === null) {
      const own = carrier && outlivesHealth(carrier) ? carrier : null;
      steps.push({ kind: "gone", dose, original, carrier: own });
      continue;
    }
    if (dose.kind === "moved" && mine) returned.add(carrier.externalId);
    steps.push({
      kind: "return",
      dose,
      original,
      carrier: mine || dose.kind === "joined" ? carrier : null,
      stays:
        dose.kind === "joined" ||
        // Recorded here as well since the merge, so it is on both.
        (takenInHealthLog(carrier) && carrier.takenVia !== original.takenVia),
    });
  }
  return steps;
}

/** What the dose says without what the merge had filled in. */
function ownDetails(
  carrier: DoseRow,
  dose: MergeDose,
  before: Pick<DoseRow, "doseTaken" | "injectionSite">,
): Pick<DoseRow, "doseTaken" | "injectionSite"> {
  const kept = <T>(now: T, filled: T | null, was: T) =>
    filled !== null && now === filled ? was : now;
  return {
    doseTaken: kept(carrier.doseTaken, dose.filledDose, before.doseTaken),
    injectionSite: kept(
      carrier.injectionSite,
      dose.filledSite,
      before.injectionSite,
    ),
  };
}

const NO_DETAILS = { doseTaken: null, injectionSite: null };

/** The original as it was, with a correction made since. */
function returnedOutcome(
  original: DoseRow,
  carrier: DoseRow,
  dose: MergeDose,
  free: FreeInstants,
) {
  // A shift by milliseconds is the merge's own, off a held instant.
  const sameTime =
    original.takenAt !== null &&
    carrier.takenAt !== null &&
    Math.abs(original.takenAt.getTime() - carrier.takenAt.getTime()) < 1_000;
  const takenAt = sameTime ? original.takenAt : carrier.takenAt;
  const adHoc = original.takenAt?.getTime() === original.scheduledFor.getTime();
  return {
    takenAt,
    skipped: carrier.skipped,
    ...ownDetails(carrier, dose, original),
    takenVia: carrier.takenVia,
    autoRecorded: carrier.autoRecorded,
    externalId: original.externalId ?? carrier.externalId,
    ...(adHoc &&
      takenAt !== null &&
      !sameTime && { scheduledFor: free.take(takenAt) }),
  };
}

const outcomeKey = (
  row: Omit<ReturnType<typeof returnedOutcome>, "scheduledFor">,
) =>
  JSON.stringify([
    row.takenAt,
    row.skipped,
    row.doseTaken,
    row.injectionSite,
    row.takenVia,
    row.autoRecorded,
    row.externalId,
  ]);

/** The dose leaves the medication that stays. */
async function dropCarrier(
  tx: MergeTx,
  s: Separation,
  carrier: DoseRow,
  kind: string,
  now: Date,
): Promise<void> {
  const arrived = kind === "arrived";
  // The dose that made the row may be another one than it records now.
  const made = s.doses.find((d) => d.doseId === carrier.id && d.replacedId);
  const replaced = s.rows.get(made?.replacedId ?? "");
  const tookOver = replaced?.takenAt != null;
  if (!tookOver && carrier.inventoryConsumption !== null) {
    await restoreForIntake({
      client: tx,
      userId: s.userId,
      eventId: carrier.id,
    });
  }
  // A skip the phone's take had replaced since the merge comes back.
  const skip = !arrived
    ? null
    : await tx.medicationIntakeReplacedOutcome.findFirst({
        where: { intakeEventId: carrier.id, skipped: true },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true },
      });
  await tx.medicationIntakeEvent.update({
    where: { id: carrier.id },
    data: {
      ...(skip
        ? {
            takenAt: null,
            skipped: true,
            doseTaken: null,
            injectionSite: null,
            externalId: null,
            takenVia: null,
          }
        : { deletedAt: now }),
      syncVersion: { increment: 1 },
    },
  });
  if (!replaced || replaced.deletedAt === null) return;
  await tx.medicationIntakeEvent.update({
    where: { id: replaced.id },
    data: {
      ...REVIVE,
      // What an automatic take had drawn is still drawn, or was given back.
      ...(tookOver && {
        inventoryConsumption:
          carrier.inventoryConsumption === null
            ? Prisma.DbNull
            : toJson(carrier.inventoryConsumption),
      }),
    },
  });
}

/** The person's own dose stays, without what the phone's record gave it. */
async function release(
  tx: MergeTx,
  carrier: DoseRow,
  dose: MergeDose,
): Promise<void> {
  const own = ownDetails(carrier, dose, NO_DETAILS);
  const joined =
    dose.externalId !== null && carrier.externalId === dose.externalId;
  if (
    !joined &&
    own.doseTaken === carrier.doseTaken &&
    own.injectionSite === carrier.injectionSite
  ) {
    return;
  }
  await tx.medicationIntakeEvent.update({
    where: { id: carrier.id },
    data: {
      ...own,
      ...(joined && { externalId: null }),
      syncVersion: { increment: 1 },
    },
  });
}

/** The row a dose sent since the merge gets on the Apple Health medication. */
function arrivedRow(
  s: Separation,
  { dose, carrier, stays }: Extract<Step, { kind: "arrival" }>,
  free: FreeInstants,
  now: Date,
): Prisma.MedicationIntakeEventCreateManyInput {
  // Corrected here since, or as the phone sent it.
  const from = carrier && !stays ? carrier : null;
  const takenAt = from ? from.takenAt : dose.takenAt;
  const slot = dose.scheduledFor ?? takenAt ?? now;
  // An unscheduled take is marked by both columns being one instant.
  const adHoc = slot.getTime() === (dose.takenAt ?? slot).getTime();
  const at = free.take(adHoc ? (takenAt ?? slot) : slot);
  return {
    userId: s.userId,
    medicationId: s.fromId,
    scheduledFor: at,
    takenAt: takenAt && adHoc ? at : takenAt,
    skipped: takenAt === null,
    source: "APPLE_HEALTH",
    takenVia: takenAt && "APPLE_HEALTH",
    externalId: dose.externalId,
    ...(from
      ? ownDetails(from, dose, dose)
      : {
          doseTaken: dose.doseTaken,
          injectionSite: dose.injectionSite,
        }),
  };
}

async function carryOut(tx: MergeTx, s: Separation, steps: Step[]) {
  const now = new Date();
  const { userId, fromId } = s;
  const asTheyWere: string[] = [];
  const corrected: {
    original: DoseRow;
    outcome: ReturnType<typeof returnedOutcome>;
  }[] = [];
  const arrivals: Prisma.MedicationIntakeEventCreateManyInput[] = [];
  const refunds: string[] = [];
  const free = new FreeInstants(
    [...s.rows.values()].filter((row) => row.medicationId === fromId),
  );
  // First everything leaves the medication that stays: an Apple Health id is
  // on one live row at a time.
  for (const step of steps) {
    const { dose, carrier } = step;
    if (step.kind === "gone") {
      refunds.push(step.original.id);
      if (carrier) await release(tx, carrier, dose);
      continue;
    }
    if (carrier && step.stays) await release(tx, carrier, dose);
    else if (carrier) await dropCarrier(tx, s, carrier, dose.kind, now);
    if (step.kind === "arrival") {
      arrivals.push(arrivedRow(s, step, free, now));
      continue;
    }
    const outcome =
      carrier && !step.stays
        ? returnedOutcome(step.original, carrier, dose, free)
        : null;
    if (!outcome || outcomeKey(outcome) === outcomeKey(step.original)) {
      asTheyWere.push(step.original.id);
    } else {
      corrected.push({ original: step.original, outcome });
    }
  }

  // The open and missed rows of its own plan, tombstoned with the merge.
  const named = new Set(s.doses.map((dose) => dose.originalId));
  for (const row of s.rows.values()) {
    if (
      row.medicationId === fromId &&
      row.deletedAt?.getTime() === s.mergedAt.getTime() &&
      !named.has(row.id)
    ) {
      asTheyWere.push(row.id);
    }
  }
  await tx.medicationIntakeEvent.updateMany({
    where: { id: { in: asTheyWere }, userId },
    data: REVIVE,
  });
  const taken: { id: string; takenAt: Date | null }[] = [];
  for (const { original, outcome } of corrected) {
    await tx.medicationIntakeEvent.update({
      where: { id: original.id },
      data: { ...REVIVE, ...outcome },
    });
    if (outcome.takenAt === null) refunds.push(original.id);
    else if (original.takenAt === null) {
      taken.push({ id: original.id, takenAt: outcome.takenAt });
    }
  }
  if (arrivals.length > 0) {
    taken.push(
      ...(await tx.medicationIntakeEvent.createManyAndReturn({
        data: arrivals,
        select: { id: true, takenAt: true },
      })),
    );
  }
  for (const eventId of refunds) {
    await restoreForIntake({ client: tx, userId, eventId });
  }
  for (const { id, takenAt } of taken) {
    if (takenAt === null) continue;
    await consumeForIntake({
      client: tx,
      userId,
      medicationId: fromId,
      eventId: id,
      intakeAt: takenAt,
    });
  }
}

export interface MergedMedication {
  medicationId: string;
  name: string;
  /** Null once the two can no longer be separated. */
  separableUntil: string | null;
  /** Doses the Apple Health medication gets back. */
  returning: number;
}

/** The Apple Health medication merged into this one, if there is one. */
export async function mergedInto(
  userId: string,
  intoId: string,
): Promise<MergedMedication | null> {
  const merge = await prisma.medicationMerge.findFirst({
    where: { userId, intoId },
    select: {
      medicationId: true,
      mergedAt: true,
      medication: { select: { name: true } },
    },
  });
  if (!merge) return null;
  const { medicationId } = merge;
  const { name } = merge.medication;
  const until = separableUntil(merge.mergedAt);
  if (until <= new Date()) {
    return { medicationId, name, separableUntil: null, returning: 0 };
  }
  const steps = planSeparation(
    await loadSeparation(prisma, userId, medicationId),
  );
  return {
    medicationId,
    name,
    separableUntil: until.toISOString(),
    returning: steps.filter((step) => step.kind !== "gone").length,
  };
}

/** Take the merge back. Answers the medication the doses came from. */
export async function separateMedication(
  userId: string,
  fromId: string,
): Promise<{ intoId: string }> {
  return retryMergeRace(() =>
    prisma.$transaction(async (tx) => {
      const merge = await tx.medicationMerge.findFirst({
        where: { medicationId: fromId, userId },
        select: { intoId: true },
      });
      if (!merge) throw new MergeRefused("notFound");
      await lockPair(tx, userId, [fromId, merge.intoId]);
      const s = await loadSeparation(tx, userId, fromId);
      await carryOut(tx, s, planSeparation(s));
      await handBack(tx, parseHandedOver(s.handedOver), fromId, s.intoId);
      await tx.medication.update({
        where: { id: fromId },
        data: { active: s.wasActive },
      });
      await tx.medicationMerge.delete({ where: { medicationId: fromId } });
      return { intoId: s.intoId };
    }, MERGE_TX),
  );
}
