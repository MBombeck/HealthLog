/**
 * Hand the recorded doses of a merged Apple Health medication to the one it
 * stands for (#2247), by the plan of `plan-doses.ts`.
 *
 * An intake row is never rewritten under another medication. A dose that
 * moves becomes a new row there and its own row a tombstone, the way every
 * correction of an intake is written, so paired phones follow through the
 * sync feed and the original is still there to bring back. A row the dose
 * takes the place of (open, missed, skipped, automatic) is kept the same way.
 *
 * No stock is touched on either side. What a moved dose drew came off the
 * hidden medication's own packs and stays noted on its original row. A dose
 * that takes the place of an automatic record takes over what that one drew.
 */
import { Prisma } from "@/generated/prisma/client";
import { toJson } from "@/lib/db";
import {
  attributeTakenToSlot,
  resolveForcedSlotBand,
} from "@/lib/medications/scheduling/attribute-intake";
import { namedSlotCountsForTake } from "@/lib/medications/scheduling/named-slot";
import { loadAttributeMedication } from "@/lib/medications/scheduling/slot-upsert";

import {
  planDoses,
  type DosePlan,
  type DoseRow,
  type SlotBinder,
} from "./plan-doses";

export type MergeTx = Prisma.TransactionClient;

const CHUNK = 500;

function chunks<T>(rows: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += CHUNK) {
    out.push(rows.slice(i, i + CHUNK));
  }
  return out;
}

/** A row changed between reading and writing it: the whole merge starts over. */
export class MergeRace extends Error {
  constructor() {
    super("A dose changed while the medications were merged");
  }
}

interface CarryInput {
  userId: string;
  userTz: string;
  /** The Apple Health medication. */
  fromId: string;
  intoId: string;
}

function liveRows(
  client: MergeTx,
  userId: string,
  medicationId: string,
): Promise<DoseRow[]> {
  return client.medicationIntakeEvent.findMany({
    where: { userId, medicationId, deletedAt: null },
    orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
  });
}

/**
 * The binding a synced take gets (`resolveSlotForWriteByBand` and
 * `bindNamedTake`), from one read of the plan instead of one per dose.
 */
async function slotBinder(
  client: MergeTx,
  input: CarryInput,
  onto: readonly DoseRow[],
): Promise<SlotBinder> {
  const loaded = await loadAttributeMedication({
    userId: input.userId,
    medicationId: input.intoId,
    client,
  });
  if (!loaded) {
    return {
      bindTake: () => ({ slot: null, attributionSource: "AUTO" }),
      bindSkip: () => null,
    };
  }
  const rolling = loaded.medication.schedules.some(
    (s) => s.rollingIntervalDays !== null,
  );
  const takes = onto
    .flatMap((r) => (r.takenAt && !r.skipped ? [r.takenAt] : []))
    .sort((a, b) => a.getTime() - b.getTime());
  const shared = (around: Date) => ({
    ...loaded,
    userTz: input.userTz,
    intakeInstants: rolling ? takes.filter((t) => t <= around) : undefined,
  });
  const byBand = (takenAt: Date) =>
    attributeTakenToSlot({ ...shared(takenAt), takenAt }).slotInstant;
  const named = (slotInstant: Date) =>
    resolveForcedSlotBand({ ...shared(slotInstant), slotInstant });
  return {
    bindTake: (takenAt, scheduledFor) => {
      const slot = byBand(takenAt);
      if (slot?.getTime() !== scheduledFor.getTime()) {
        const band = named(scheduledFor);
        if (
          band &&
          band.at.getTime() !== slot?.getTime() &&
          namedSlotCountsForTake(band, takenAt)
        ) {
          return { slot: band.at, attributionSource: "USER_PIN" };
        }
      }
      return { slot, attributionSource: "AUTO" };
    },
    bindSkip: (scheduledFor) => named(scheduledFor)?.at ?? byBand(scheduledFor),
  };
}

/** What the merge would do with the doses. */
export async function planCarry(
  client: MergeTx,
  input: CarryInput,
): Promise<{ plan: DosePlan[]; from: DoseRow[] }> {
  const from = await liveRows(client, input.userId, input.fromId);
  const onto = await liveRows(client, input.userId, input.intoId);
  return {
    from,
    plan: planDoses({
      from,
      onto,
      binder: await slotBinder(client, input, onto),
      userTz: input.userTz,
    }),
  };
}

/** Tombstone exactly these live rows, at the version they were read. */
async function tombstone(tx: MergeTx, rows: readonly DoseRow[], at: Date) {
  for (const chunk of chunks(rows)) {
    const gone = await tx.medicationIntakeEvent.updateMany({
      where: {
        deletedAt: null,
        OR: chunk.map(({ id, syncVersion }) => ({ id, syncVersion })),
      },
      data: { deletedAt: at, syncVersion: { increment: 1 } },
    });
    if (gone.count !== chunk.length) throw new MergeRace();
  }
}

function movedRow(
  input: CarryInput,
  plan: Extract<DosePlan, { kind: "moved" }>,
): Prisma.MedicationIntakeEventCreateManyInput {
  const { row, replaces } = plan;
  // Only an automatic take has drawn from the packs the dose belongs to now.
  const drawn = replaces?.takenAt ? replaces.inventoryConsumption : null;
  return {
    userId: input.userId,
    medicationId: input.intoId,
    scheduledFor: plan.scheduledFor,
    takenAt: plan.takenAt,
    skipped: row.skipped,
    autoRecorded: row.autoRecorded,
    attributionSource: plan.attributionSource,
    takenVia: row.takenVia,
    source: row.source,
    injectionSite: row.injectionSite,
    doseTaken: row.doseTaken,
    externalId: row.externalId,
    ...(drawn !== null &&
      !row.skipped && { inventoryConsumption: toJson(drawn) }),
  };
}

/**
 * Write the plan. Every row it touches must still be at the version the plan
 * was made from, else {@link MergeRace} rolls the transaction back. A row
 * somebody put on a chosen slot meanwhile fails the live-slot unique, which
 * does the same.
 */
export async function carryDoses(
  tx: MergeTx,
  input: CarryInput,
  now: Date,
): Promise<{ moved: number; joined: number }> {
  const { plan, from } = await planCarry(tx, input);
  const moved = plan.filter((p) => p.kind === "moved");
  const joined = plan.filter((p) => p.kind === "joined");

  // Every live row leaves, the open and missed ones too: they are slots of a
  // plan that is not shown any more.
  await tombstone(tx, from, now);
  await tombstone(
    tx,
    moved.flatMap((p) => (p.replaces ? [p.replaces] : [])),
    now,
  );

  for (const chunk of chunks(moved)) {
    const written = await tx.medicationIntakeEvent.createManyAndReturn({
      data: chunk.map((p) => movedRow(input, p)),
      select: { id: true, scheduledFor: true },
    });
    const idAt = new Map(written.map((r) => [r.scheduledFor.getTime(), r.id]));
    await tx.medicationMergeDose.createMany({
      data: chunk.map((p) => ({
        medicationId: input.fromId,
        kind: "moved",
        originalId: p.row.id,
        doseId: idAt.get(p.scheduledFor.getTime())!,
        replacedId: p.replaces?.id ?? null,
        externalId: p.row.externalId,
        createdAt: now,
      })),
    });
  }

  const attached = joined.filter((p) => p.attach);
  for (const chunk of chunks(attached)) {
    const updated = await tx.$executeRaw`
      UPDATE "medication_intake_events" AS e
      SET "external_id" = seen."external_id",
          "updated_at" = ${now},
          "sync_version" = e."sync_version" + 1
      FROM unnest(
        ${chunk.map((p) => p.onto.id)}::text[],
        ${chunk.map((p) => p.onto.syncVersion)}::int[],
        ${chunk.map((p) => p.row.externalId!)}::text[]
      ) AS seen("id", "version", "external_id")
      WHERE e."id" = seen."id"
        AND e."sync_version" = seen."version"
        AND e."external_id" IS NULL
        AND e."deleted_at" IS NULL
    `;
    if (updated !== chunk.length) throw new MergeRace();
  }
  for (const chunk of chunks(joined)) {
    await tx.medicationMergeDose.createMany({
      data: chunk.map((p) => ({
        medicationId: input.fromId,
        kind: "joined",
        originalId: p.row.id,
        doseId: p.onto.id,
        externalId: p.attach ? p.row.externalId : null,
        createdAt: now,
      })),
    });
  }
  return { moved: moved.length, joined: joined.length };
}
