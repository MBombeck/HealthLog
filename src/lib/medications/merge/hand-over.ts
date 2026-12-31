/**
 * What hangs on a merged Apple Health medication besides its doses (#2247).
 *
 * Handed over, so it is found on the medication that stays: side effects,
 * linked documents, visits and conditions, and the seizure diary's rescue
 * entries. A link the other medication has already stays behind. The ids are
 * kept on the merge, and separating hands exactly those back.
 *
 * Not handed over: its own name, plan, courses, stock, note, category,
 * composition and targets. Those are the other medication's to say, and they
 * stay on the hidden row as they are.
 */
import { z } from "zod/v4";

import {
  listMovableMedicationLinks,
  moveMedicationLinks,
} from "@/lib/links/medication-merge-links";

import type { MergeTx } from "./carry-doses";

const ids = z.array(z.string()).default([]);

export const handedOverSchema = z.object({
  sideEffects: ids,
  documentLinks: ids,
  encounterLinks: ids,
  conditionLinks: ids,
  rescueTypes: ids,
  rescueDoses: ids,
});

export type HandedOver = z.output<typeof handedOverSchema>;

/** The stored ids; anything unreadable hands nothing back. */
export function parseHandedOver(value: unknown): HandedOver {
  const parsed = handedOverSchema.safeParse(value);
  return parsed.success ? parsed.data : handedOverSchema.parse({});
}

const idsOf = (rows: { id: string }[]) => rows.map((row) => row.id);

async function collect(
  tx: MergeTx,
  fromId: string,
  intoId: string,
): Promise<HandedOver> {
  const from = { medicationId: fromId };
  const select = { id: true } as const;
  const orderBy = { id: "asc" } as const;
  return {
    sideEffects: idsOf(
      await tx.medicationSideEffect.findMany({
        where: from,
        select,
        orderBy: { id: "asc" },
      }),
    ),
    ...(await listMovableMedicationLinks(tx, fromId, intoId)),
    rescueTypes: idsOf(
      await tx.seizureTypeProfile.findMany({
        where: { rescueMedicationId: fromId },
        select,
        orderBy,
      }),
    ),
    rescueDoses: idsOf(
      await tx.seizureRescueDose.findMany({ where: from, select, orderBy }),
    ),
  };
}

/** Move the listed rows from one medication to the other. */
async function move(
  tx: MergeTx,
  rows: HandedOver,
  fromId: string,
  toId: string,
): Promise<void> {
  const of = (list: string[]) => ({
    where: { id: { in: list }, medicationId: fromId },
    data: { medicationId: toId },
  });
  await tx.medicationSideEffect.updateMany(of(rows.sideEffects));
  await moveMedicationLinks(tx, rows, fromId, toId);
  await tx.seizureTypeProfile.updateMany({
    where: { id: { in: rows.rescueTypes }, rescueMedicationId: fromId },
    data: { rescueMedicationId: toId },
  });
  await tx.seizureRescueDose.updateMany(of(rows.rescueDoses));
}

/** Hand everything over, after the doses went. Answers what was handed. */
export async function handOver(
  tx: MergeTx,
  fromId: string,
  intoId: string,
): Promise<HandedOver> {
  const rows = await collect(tx, fromId, intoId);
  await move(tx, rows, fromId, intoId);
  // A rescue entry names the intake it wrote: the row that carries it now.
  await tx.$executeRaw`
    UPDATE "seizure_rescue_doses" AS s
    SET "intake_event_id" = d."dose_id"
    FROM "medication_merge_doses" AS d
    WHERE d."medication_id" = ${fromId}
      AND d."original_id" = s."intake_event_id"
      AND s."id" = ANY(${rows.rescueDoses}::text[])
  `;
  return rows;
}

/** Hand back what {@link handOver} moved, before the merge row goes. */
export async function handBack(
  tx: MergeTx,
  rows: HandedOver,
  fromId: string,
  intoId: string,
): Promise<void> {
  await tx.$executeRaw`
    UPDATE "seizure_rescue_doses" AS s
    SET "intake_event_id" = d."original_id"
    FROM "medication_merge_doses" AS d
    WHERE d."medication_id" = ${fromId}
      AND d."dose_id" = s."intake_event_id"
      AND d."original_id" IS NOT NULL
      AND s."id" = ANY(${rows.rescueDoses}::text[])
  `;
  await move(tx, rows, intoId, fromId);
}
