import type { Prisma } from "@/generated/prisma/client";
import { encryptNote } from "@/lib/crypto/note-cipher";

import { hcUnit } from "./mapper";
import { HC_SOURCE, type PendingRow } from "./pending";

/** The stored form of a new reading; `sink.ts` writes it. */
export function newReading(userId: string, row: PendingRow) {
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
  } satisfies Prisma.MeasurementCreateManyInput;
}
