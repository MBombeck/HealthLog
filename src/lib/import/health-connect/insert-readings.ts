/** The insert of new readings, beside `sink.ts`. */
import type { PrismaClient } from "@/generated/prisma/client";
import { encryptNote } from "@/lib/crypto/note-cipher";
import { insertNewMeasurementRows } from "@/lib/export/measurement-bulk-insert";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import { refusedAmong } from "@/lib/stored-or-refused";

import { hcUnit } from "./mapper";
import { HC_SOURCE, type PendingRow } from "./pending";

/**
 * Insert the rows at `indexes`. Answers which records landed
 * (`<type>|<externalId>`), and the indexes of the rows the database refuses:
 * those are left out by themselves, or one of them would hold its whole batch
 * back for good.
 */
export async function insertReadings(
  prisma: PrismaClient,
  userId: string,
  rows: readonly PendingRow[],
  indexes: readonly number[],
): Promise<{ landed: Set<string>; refused: Set<number> }> {
  const landed = new Set<string>();
  const fresh = (i: number) => {
    const row = rows[i]!;
    return {
      userId,
      type: row.type,
      value: row.value,
      valueMin: row.valueMin ?? null,
      valueMax: row.valueMax ?? null,
      unit: hcUnit(row.type),
      source: HC_SOURCE,
      measuredAt: row.measuredAt,
      externalId: row.externalId,
      externalSourceVersion: row.origin ?? null,
      glucoseContext: row.glucoseContext ?? null,
      sleepStage: row.sleepStage,
      deviceType: row.deviceType,
      recordingMethod: row.recordingMethod ?? null,
      notesEncrypted: encryptNote(row.note),
    };
  };
  const refused = await underMeasurementLock(prisma, userId, (tx) =>
    refusedAmong(tx, indexes, async (some) => {
      const inserted = await insertNewMeasurementRows(tx, some.map(fresh), {
        exclusionsApplied: true,
      });
      for (const r of inserted) landed.add(`${r.type}|${r.externalId}`);
    }),
  );
  return { landed, refused: new Set(refused) };
}
