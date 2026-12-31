/**
 * "This Apple Health medication is one I already track" (#2247).
 *
 * The person says it once, per medication; nothing here ever decides it. The
 * medication that stays keeps its name, plan, stock, reminders and note. The
 * Apple Health one is hidden with everything of its own on it, its doses and
 * links go over (`carry-doses.ts`, `hand-over.ts`), and what the phone sends
 * for it from then on lands on the other one (`targets.ts`).
 */
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { retryLostRace } from "@/lib/medications/scheduling/slot-lock";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";

import { carryDoses, MergeRace, planCarry, type MergeTx } from "./carry-doses";
import { handOver } from "./hand-over";
import { NOT_MERGED_AWAY } from "./not-merged";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How long a merge can be taken back. The originals of the doses are
 * tombstones, kept 75 days (`TOMBSTONE_RETENTION_DAYS`), so within this time
 * every one of them is still there.
 */
export const SEPARABLE_DAYS = 30;

/** A merge writes thousands of rows for a long history. */
export const MERGE_TX = { maxWait: 10_000, timeout: 55_000 } as const;

export function separableUntil(mergedAt: Date): Date {
  return new Date(mergedAt.getTime() + SEPARABLE_DAYS * DAY_MS);
}

export type MergeRefusal =
  | "notFound"
  | "notAppleHealth"
  | "target"
  | "importRunning"
  | "rescue"
  | "changed";

export const MERGE_REFUSALS = {
  notFound: {
    errorCode: "medications.merge.notFound",
    status: 404,
    message: "Medication not found",
  },
  notAppleHealth: {
    errorCode: "medications.merge.notAppleHealth",
    status: 422,
    message: "Only a medication from Apple Health can be merged",
  },
  target: {
    errorCode: "medications.merge.target",
    status: 422,
    message: "The medication cannot take the doses of another one",
  },
  importRunning: {
    errorCode: "medications.merge.importRunning",
    status: 409,
    message: "A dose import is still running",
  },
  rescue: {
    errorCode: "medications.merge.rescue",
    status: 422,
    message:
      "The medication is a rescue medication and the other one is not as-needed",
  },
  changed: {
    errorCode: "medications.merge.changed",
    status: 409,
    message: "The doses changed since the preview",
  },
} as const satisfies Record<
  MergeRefusal,
  { errorCode: string; status: number; message: string }
>;

export class MergeRefused extends Error {
  constructor(readonly reason: MergeRefusal) {
    super(reason);
  }
}

interface MergeInput {
  user: { id: string; timezone: string | null };
  /** The Apple Health medication. */
  fromId: string;
  intoId: string;
}

/**
 * What can take over an Apple Health medication: an active medication of the
 * person's own whose doses are tracked. A record-only medication would drop
 * every dose the phone sends, and a one-time dose has no room for a second.
 */
const TARGET_WHERE = {
  ...NOT_MERGED_AWAY,
  externalSource: null,
  active: true,
  trackIntake: true,
  oneShot: false,
} satisfies Prisma.MedicationWhereInput;

async function checkPair(
  client: MergeTx,
  { user, fromId, intoId }: MergeInput,
) {
  const from = await client.medication.findFirst({
    where: { id: fromId, userId: user.id, ...NOT_MERGED_AWAY },
    select: {
      externalSource: true,
      active: true,
      noteEncrypted: true,
      _count: {
        select: { schedules: true, inventoryItems: true, seizureTypes: true },
      },
    },
  });
  if (!from) throw new MergeRefused("notFound");
  if (from.externalSource !== "APPLE_HEALTH") {
    throw new MergeRefused("notAppleHealth");
  }
  const into = await client.medication.findFirst({
    where: { id: intoId, userId: user.id, ...TARGET_WHERE },
    select: { id: true, name: true, asNeeded: true },
  });
  if (!into || intoId === fromId) throw new MergeRefused("target");
  // The seizure diary writes a rescue dose only on an as-needed medication.
  if (from._count.seizureTypes > 0 && !into.asNeeded) {
    throw new MergeRefused("rescue");
  }
  const importing = await client.medicationIntakeImportJob.count({
    where: {
      recordUserId: user.id,
      status: { in: ["queued", "running"] },
      OR: [{ medicationId: null }, { medicationId: { in: [fromId, intoId] } }],
    },
  });
  if (importing > 0) throw new MergeRefused("importRunning");
  return { from, into };
}

const carryInput = ({ user, fromId, intoId }: MergeInput) => ({
  userId: user.id,
  userTz: user.timezone || DEFAULT_TIMEZONE,
  fromId,
  intoId,
});

export interface MergePreview {
  /** Doses that move over. */
  moved: number;
  /** Doses both sides have, kept once. */
  joined: number;
  /** The hidden medication has a plan, stock or note of its own. */
  setsAside: boolean;
  separableDays: number;
}

/** What confirming would do. Reads only. */
export async function previewMerge(input: MergeInput): Promise<MergePreview> {
  const { from } = await checkPair(prisma, input);
  const { plan } = await planCarry(prisma, carryInput(input));
  const moved = plan.filter((p) => p.kind === "moved").length;
  return {
    moved,
    joined: plan.length - moved,
    setsAside:
      from._count.schedules > 0 ||
      from._count.inventoryItems > 0 ||
      from.noteEncrypted !== null,
    separableDays: SEPARABLE_DAYS,
  };
}

/**
 * Both medication rows, for the rest of the transaction. An intake insert
 * takes a key-share lock on its medication, so none slips in between.
 */
export async function lockPair(
  tx: MergeTx,
  userId: string,
  medicationIds: string[],
): Promise<void> {
  await tx.$queryRaw`
    SELECT "id" FROM "medications"
    WHERE "id" = ANY(${medicationIds}::text[]) AND "user_id" = ${userId}
    ORDER BY "id"
    FOR UPDATE
  `;
}

/** Run a merge step, and once more when a dose changed underneath it. */
export async function retryMergeRace<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await retryLostRace(run);
  } catch (err) {
    if (!(err instanceof MergeRace)) throw err;
    return retryLostRace(run);
  }
}

/**
 * Merge, if the counts are still those the person confirmed. Throws
 * {@link MergeRefused} and writes nothing otherwise.
 */
export async function mergeMedication(
  input: MergeInput & { expected: { moved: number; joined: number } },
): Promise<void> {
  const { user, fromId, intoId, expected } = input;
  await retryMergeRace(() =>
    prisma.$transaction(async (tx) => {
      await lockPair(tx, user.id, [fromId, intoId]);
      const { from } = await checkPair(tx, input);
      const now = new Date();
      await tx.medicationMerge.create({
        data: {
          medicationId: fromId,
          intoId,
          userId: user.id,
          mergedAt: now,
          wasActive: from.active,
        },
      });
      const done = await carryDoses(tx, carryInput(input), now);
      if (done.moved !== expected.moved || done.joined !== expected.joined) {
        throw new MergeRefused("changed");
      }
      const handedOver = await handOver(tx, fromId, intoId);
      await tx.medicationMerge.update({
        where: { medicationId: fromId },
        data: { handedOver: { ...handedOver } },
      });
      await tx.medication.update({
        where: { id: fromId },
        data: { active: false },
      });
    }, MERGE_TX),
  );
}

/** The words of a name without amounts, to compare two spellings of a drug. */
function nameWords(name: string): string[] {
  return name
    .toLocaleLowerCase()
    .split(/[^\p{L}]+/u)
    .filter((word) => word.length >= 4);
}

export interface MergeCandidate {
  id: string;
  name: string;
  dose: string;
}

/**
 * The medications an Apple Health one can stand for, by name, and the one the
 * picker opens on: the only one that shares a drug code or the first word of
 * the name. Null when none or several do.
 */
export async function mergeCandidates(
  userId: string,
  medicationId: string,
): Promise<{ candidates: MergeCandidate[]; suggestedId: string | null }> {
  const from = await prisma.medication.findFirst({
    where: { id: medicationId, userId, ...NOT_MERGED_AWAY },
    select: {
      externalSource: true,
      name: true,
      rxNormCode: true,
      atcCode: true,
    },
  });
  if (!from) throw new MergeRefused("notFound");
  if (from.externalSource !== "APPLE_HEALTH") {
    return { candidates: [], suggestedId: null };
  }
  const rows = await prisma.medication.findMany({
    where: { userId, ...TARGET_WHERE },
    select: {
      id: true,
      name: true,
      dose: true,
      rxNormCode: true,
      atcCode: true,
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  const first = nameWords(from.name)[0];
  const alike = rows.filter(
    (row) =>
      (row.rxNormCode !== null && row.rxNormCode === from.rxNormCode) ||
      (row.atcCode !== null && row.atcCode === from.atcCode) ||
      (first !== undefined && nameWords(row.name)[0] === first),
  );
  return {
    candidates: rows.map(({ id, name, dose }) => ({ id, name, dose })),
    suggestedId: alike.length === 1 ? alike[0].id : null,
  };
}

/**
 * Doses that reached the hidden row although it is merged: a request that had
 * read the medication before the merge committed. They follow the others.
 */
export async function carryStragglers(user: MergeInput["user"]): Promise<void> {
  const merges = await prisma.medicationMerge.findMany({
    where: { userId: user.id },
    select: { medicationId: true, intoId: true },
    orderBy: { medicationId: "asc" },
  });
  for (const { medicationId: fromId, intoId } of merges) {
    const straggler = await prisma.medicationIntakeEvent.findFirst({
      where: { userId: user.id, medicationId: fromId, deletedAt: null },
      select: { id: true },
    });
    if (!straggler) continue;
    await retryMergeRace(() =>
      prisma.$transaction(async (tx) => {
        await lockPair(tx, user.id, [fromId, intoId]);
        const still = await tx.medicationMerge.findFirst({
          where: { medicationId: fromId, intoId },
          select: { medicationId: true },
        });
        if (!still) return;
        await carryDoses(tx, carryInput({ user, fromId, intoId }), new Date());
      }, MERGE_TX),
    );
  }
}
