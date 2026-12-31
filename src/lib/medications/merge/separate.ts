/**
 * Take a merge back (#2247): the Apple Health medication returns with its own
 * plan, stock and note, and with its doses.
 *
 * - A dose that moved goes back to its original row. A correction made since
 *   goes with it, and a dose deleted since stays deleted.
 * - A dose both sides had is on both again.
 * - A dose the phone sent since the merge goes to the Apple Health
 *   medication. With several of them merged into one the phone's entry does
 *   not say which it was for; such a dose stays where it is, and the preview
 *   counts it (`staying`).
 * - A dose recorded by the person since stays where they recorded it.
 */
import { Prisma } from "@/generated/prisma/client";
import { prisma, toJson } from "@/lib/db";
import { restoreForIntake } from "@/lib/medications/inventory/consumption";
import {
  outlivesHealth,
  takenInHealthLog,
} from "@/lib/medications/scheduling/dose-rule";
import {
  appleHealthDeletion,
  deletedInHealthLog,
} from "@/lib/sync/tombstone-repost";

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
  const row = s.rows.get(dose.doseId);
  if (row && row.deletedAt === null && row.medicationId === s.intoId) {
    return row;
  }
  return (dose.externalId && s.byExternalId.get(dose.externalId)) || null;
}

type Step =
  /** The original comes back; `carrier` leaves, or stays without the id. */
  | {
      kind: "return";
      dose: MergeDose;
      original: DoseRow;
      carrier: DoseRow;
      carrierStays: boolean;
    }
  /** Deleted since; the original stays deleted. */
  | { kind: "gone"; dose: MergeDose; original: DoseRow; byHealth: boolean }
  /** Sent since the merge: a new row, `carrier` as above. */
  | {
      kind: "arrival";
      dose: MergeDose;
      carrier: DoseRow;
      carrierStays: boolean;
    };

/** What happens to each dose; counted for the preview, then carried out. */
function planSeparation(s: Separation): Step[] {
  const steps: Step[] = [];
  const used = new Set<string>();
  for (const dose of s.doses) {
    const carrier = carrierOf(s, dose);
    if (dose.kind === "arrived") {
      if (!carrier || used.has(carrier.id)) continue;
      const own = outlivesHealth(carrier);
      // The person's own dose without the id: deleted in Apple Health since.
      if (own && carrier.externalId !== dose.externalId) continue;
      used.add(carrier.id);
      steps.push({ kind: "arrival", dose, carrier, carrierStays: own });
      continue;
    }
    const original = s.rows.get(dose.originalId ?? "");
    if (!original) continue;
    const idTaken =
      dose.kind === "joined" &&
      dose.externalId !== null &&
      carrier?.externalId !== dose.externalId;
    if (!carrier || used.has(carrier.id) || idTaken) {
      const last = s.rows.get(dose.doseId);
      const byHealth =
        idTaken && carrier !== null
          ? true
          : last?.deletedAt != null && !deletedInHealthLog(last);
      steps.push({ kind: "gone", dose, original, byHealth });
      continue;
    }
    if (dose.kind === "joined") {
      steps.push({
        kind: "return",
        dose,
        original,
        carrier,
        carrierStays: true,
      });
      continue;
    }
    used.add(carrier.id);
    steps.push({
      kind: "return",
      dose,
      original,
      carrier,
      // Recorded here as well since the merge, so it is on both.
      carrierStays:
        takenInHealthLog(carrier) && carrier.takenVia !== original.takenVia,
    });
  }
  return steps;
}

/** The original as it was, with a correction made since. */
function returnedOutcome(
  original: DoseRow,
  carrier: DoseRow,
  free: FreeInstants,
): Prisma.MedicationIntakeEventUpdateInput {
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
    doseTaken: carrier.doseTaken,
    injectionSite: carrier.injectionSite,
    takenVia: carrier.takenVia,
    autoRecorded: carrier.autoRecorded,
    externalId: carrier.externalId,
    ...(adHoc &&
      takenAt !== null &&
      !sameTime && { scheduledFor: free.take(takenAt) }),
  };
}

const outcomeKey = (row: {
  takenAt?: unknown;
  skipped?: unknown;
  doseTaken?: unknown;
  injectionSite?: unknown;
  takenVia?: unknown;
  autoRecorded?: unknown;
  externalId?: unknown;
}) =>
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
  { replacedId, kind }: Pick<MergeDose, "replacedId" | "kind">,
  now: Date,
): Promise<void> {
  const arrived = kind === "arrived";
  const replaced = replacedId ? s.rows.get(replacedId) : undefined;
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

async function releaseId(tx: MergeTx, carrier: DoseRow): Promise<void> {
  if (carrier.externalId === null) return;
  await tx.medicationIntakeEvent.update({
    where: { id: carrier.id },
    data: { externalId: null, syncVersion: { increment: 1 } },
  });
}

async function carryOut(tx: MergeTx, s: Separation, steps: Step[]) {
  const now = new Date();
  const asTheyWere: string[] = [];
  const corrected: {
    id: string;
    outcome: Prisma.MedicationIntakeEventUpdateInput;
  }[] = [];
  const arrivals: Prisma.MedicationIntakeEventCreateManyInput[] = [];
  const free = new FreeInstants(
    [...s.rows.values()].filter((row) => row.medicationId === s.fromId),
  );
  // First everything leaves the medication that stays: an Apple Health id is
  // on one live row at a time.
  for (const step of steps) {
    if (step.kind === "gone") {
      if (step.byHealth) {
        await tx.medicationIntakeEvent.update({
          where: { id: step.original.id },
          data: { ...appleHealthDeletion(now), syncVersion: { increment: 1 } },
        });
      }
      continue;
    }
    const { dose, carrier } = step;
    if (!step.carrierStays) {
      await dropCarrier(tx, s, carrier, dose, now);
    } else if (carrier.externalId === dose.externalId) {
      await releaseId(tx, carrier);
    }
    if (step.kind === "arrival") {
      const source = step.carrierStays
        ? { takenAt: dose.takenAt, scheduledFor: dose.scheduledFor ?? now }
        : { takenAt: carrier.takenAt, scheduledFor: carrier.scheduledFor };
      const at = free.take(source.takenAt ?? source.scheduledFor);
      arrivals.push({
        userId: s.userId,
        medicationId: s.fromId,
        scheduledFor: at,
        takenAt: source.takenAt === null ? null : at,
        skipped: source.takenAt === null,
        source: "APPLE_HEALTH",
        takenVia: source.takenAt === null ? null : "APPLE_HEALTH",
        externalId: dose.externalId,
        ...(!step.carrierStays && {
          doseTaken: carrier.doseTaken,
          injectionSite: carrier.injectionSite,
          externalId: carrier.externalId,
        }),
      });
      continue;
    }
    const outcome = returnedOutcome(step.original, carrier, free);
    if (
      step.carrierStays ||
      outcomeKey(outcome) === outcomeKey(step.original)
    ) {
      asTheyWere.push(step.original.id);
    } else {
      corrected.push({ id: step.original.id, outcome });
    }
  }

  // The open and missed rows of its own plan, tombstoned with the merge.
  const named = new Set(s.doses.map((dose) => dose.originalId));
  for (const row of s.rows.values()) {
    if (
      row.medicationId === s.fromId &&
      row.deletedAt?.getTime() === s.mergedAt.getTime() &&
      !named.has(row.id)
    ) {
      asTheyWere.push(row.id);
    }
  }
  await tx.medicationIntakeEvent.updateMany({
    where: { id: { in: asTheyWere }, userId: s.userId },
    data: REVIVE,
  });
  for (const { id, outcome } of corrected) {
    await tx.medicationIntakeEvent.update({
      where: { id },
      data: { ...REVIVE, ...outcome },
    });
  }
  if (arrivals.length > 0) {
    await tx.medicationIntakeEvent.createMany({ data: arrivals });
  }
}

/** Doses from Apple Health on the medication that no merge can place. */
function countStaying(s: Separation): number {
  const known = new Set(s.doses.map((dose) => dose.doseId));
  let staying = 0;
  for (const row of s.byExternalId.values()) {
    if (!known.has(row.id) && row.createdAt > s.mergedAt) staying += 1;
  }
  return staying;
}

export interface MergedMedication {
  medicationId: string;
  name: string;
  separableUntil: string;
  /** Doses the Apple Health medication gets back. */
  returning: number;
  /** Doses from Apple Health that stay, because it is unclear whose they are. */
  staying: number;
}

/** The merges into one medication: how many, and those still separable. */
export async function mergesInto(
  userId: string,
  intoId: string,
): Promise<{ merged: MergedMedication[]; mergedCount: number }> {
  const merges = await prisma.medicationMerge.findMany({
    where: { userId, intoId },
    select: {
      medicationId: true,
      mergedAt: true,
      medication: { select: { name: true } },
    },
    orderBy: [{ mergedAt: "asc" }, { medicationId: "asc" }],
  });
  const now = new Date();
  const merged: MergedMedication[] = [];
  for (const merge of merges) {
    const until = separableUntil(merge.mergedAt);
    if (until <= now) continue;
    const s = await loadSeparation(prisma, userId, merge.medicationId);
    merged.push({
      medicationId: merge.medicationId,
      name: merge.medication.name,
      separableUntil: until.toISOString(),
      returning: planSeparation(s).filter((step) => step.kind !== "gone")
        .length,
      staying: merges.length > 1 ? countStaying(s) : 0,
    });
  }
  return { merged, mergedCount: merges.length };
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
