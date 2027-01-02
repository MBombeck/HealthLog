/** The archived plans of a medication on their way back from a backup. */
import type { Prisma } from "@/generated/prisma/client";
import { toJson } from "@/lib/db";
import {
  payloadWithLines,
  type RestoredLines,
} from "@/lib/export/restored-plan-lines";
import type { BackupPayload } from "@/lib/validations/backup";

type BackupMedication = BackupPayload["medications"][number];

/**
 * The archived schedule eras, in two passes.
 *
 * An era carries `supersededByRevisionId`, the pointer from a corrected
 * ARCHIVED row to the MANUAL one that replaced it. The column has no
 * `@relation`, so a value addressing nothing costs no error — it just stops
 * meaning anything, which is the more dangerous shape here, because every era
 * consumer SKIPS a row that carries the pointer. Lose it and the superseded
 * original goes live again beside its own correction: two overlapping eras
 * for one window, and past days minted against a plan the account had already
 * corrected.
 *
 * A portable restore mints fresh ids, so the pointer cannot travel as one. It
 * travels as a POSITION in this drug's own ordered era list, because that
 * list is the only thing both ends agree on: the builder sorts it totally
 * (validFrom, then createdAt, then id) so two eras sharing an instant cannot
 * swap places between two exports of the same account, and the pointer never
 * crosses a drug — every route that writes it scopes the update to one
 * medication — so the drug's own list is a complete address space.
 *
 * Pass one writes every era with the link NULL, because the row a link
 * addresses is as often written after the row addressing it as before. Pass
 * two patches the links once every position has an id.
 */
export async function restoreScheduleRevisions(
  tx: Prisma.TransactionClient,
  m: BackupMedication,
  medicationId: string,
  medicationIndex: number,
  unresolvedRevisionLinks: string[],
  lines: RestoredLines,
): Promise<void> {
  const revisionIds: string[] = [];
  for (const revision of m.scheduleRevisions) {
    const row = await tx.medicationScheduleRevision.create({
      data: {
        ...(revision.id ? { id: revision.id } : {}),
        medicationId,
        validFrom: new Date(revision.validFrom),
        validUntil: new Date(revision.validUntil),
        payload: toJson(payloadWithLines(revision.payload, lines)),
        source: revision.source ?? "ARCHIVED",
        supersededByRevisionId: null,
        ...(revision.createdAt
          ? { createdAt: new Date(revision.createdAt) }
          : {}),
      },
      select: { id: true },
    });
    revisionIds.push(row.id);
  }
  for (const [index, revision] of m.scheduleRevisions.entries()) {
    const to = revision.supersededByIndex;
    if (to === null || to === undefined) continue;
    // A hand-edited file can name a position this drug does not have, or the
    // era's OWN position — and a row that supersedes itself is skipped by
    // every consumer, so the era would disappear from the timeline while
    // still sitting in the table. Neither can be honoured and neither may be
    // guessed at, so the link stays NULL and the position is reported. The
    // era still restores: the window and the plan it held are the history,
    // and the correction pointer is the smaller loss.
    if (
      !Number.isInteger(to) ||
      to < 0 ||
      to >= revisionIds.length ||
      to === index
    ) {
      unresolvedRevisionLinks.push(
        `medications[${medicationIndex}].scheduleRevisions[${index}].supersededByIndex=${to}`,
      );
      continue;
    }
    await tx.medicationScheduleRevision.update({
      where: { id: revisionIds[index] },
      data: { supersededByRevisionId: revisionIds[to] },
    });
  }
}
