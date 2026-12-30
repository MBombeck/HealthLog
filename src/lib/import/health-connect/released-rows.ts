/**
 * The rows of a record that was taken back, beside `sink.ts`.
 *
 * Health Connect hands a revised record over as deleted and written again,
 * under the same record id. A deleted row still holds its record id and its
 * instant in the table's two unique keys, so the revised record would be
 * turned away by its own old rows. A deletion Health Connect reports
 * therefore gives the record id free ({@link releasedRow}), and a new row for
 * an instant such a row still holds takes that row over
 * ({@link takeOverReleasedRows}): the same row live again, so a client that
 * saw it go sees it come back.
 *
 * A row the person deleted keeps its record id and is never taken over.
 */
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import { appleHealthDeletion as sourceDeletion } from "@/lib/sync/tombstone-repost";
import { isStableExternalId } from "@/lib/validations/external-id";

import { HC_SOURCE, type PendingRow } from "./pending";

/** What a row is written with when Health Connect took its record back. */
export function releasedRow() {
  return {
    ...sourceDeletion(),
    externalId: null,
    syncVersion: { increment: 1 },
  };
}

/** An instant as UTC wall time, the way Prisma stores a DateTime. */
const wall = (at: Date) => at.toISOString().replace("Z", "");

/** Rows per statement. */
const TAKE_OVER_ROWS = 500;

/**
 * Write each row onto the released row that holds its type, instant and sleep
 * stage. Answers the ids taken over, by position in `rows`. The statement has
 * one shape whatever the number of rows, and every value is a parameter. The
 * note of the record that held the row before goes; the sink writes the new.
 */
export async function takeOverReleasedRows(
  prisma: PrismaClient,
  userId: string,
  rows: readonly PendingRow[],
): Promise<Map<number, string>> {
  const taken = new Map<number, string>();
  const sent = rows.flatMap((row, i) =>
    isStableExternalId(row.externalId) ? [{ ...row, i }] : [],
  );
  for (let at = 0; at < sent.length; at += TAKE_OVER_ROWS) {
    const chunk = sent.slice(at, at + TAKE_OVER_ROWS);
    const found = await underMeasurementLock(prisma, userId, (tx) =>
      tx.$queryRaw<Array<{ id: string; i: number }>>(Prisma.sql`
        UPDATE measurements AS m
           SET external_id = u.external_id,
               value = u.value,
               value_min = u.value_min,
               value_max = u.value_max,
               glucose_context = u.glucose_context::glucose_context,
               device_type = u.device_type,
               external_source_version = u.origin,
               recording_method = u.recording_method::recording_method,
               notes = NULL,
               notes_encrypted = NULL,
               deleted_at = NULL,
               apple_health_deleted_at = NULL,
               sync_version = m.sync_version + 1,
               updated_at = ${wall(new Date())}::timestamp(3)
          FROM unnest(
                 ${chunk.map((r) => r.i)}::int[],
                 ${chunk.map((r) => r.type)}::text[],
                 ${chunk.map((r) => wall(r.measuredAt))}::timestamp(3)[],
                 ${chunk.map((r) => r.sleepStage)}::text[],
                 ${chunk.map((r) => r.externalId)}::text[],
                 ${chunk.map((r) => r.value)}::float8[],
                 ${chunk.map((r) => r.valueMin ?? null)}::float8[],
                 ${chunk.map((r) => r.valueMax ?? null)}::float8[],
                 ${chunk.map((r) => r.glucoseContext ?? null)}::text[],
                 ${chunk.map((r) => r.deviceType)}::text[],
                 ${chunk.map((r) => r.origin ?? null)}::text[],
                 ${chunk.map((r) => r.recordingMethod ?? null)}::text[]
               ) AS u(i, type, measured_at, sleep_stage, external_id, value,
                      value_min, value_max, glucose_context, device_type,
                      origin, recording_method)
         WHERE m.user_id = ${userId}
           AND m.source = ${HC_SOURCE}::measurement_source
           AND m.type = u.type::measurement_type
           AND m.measured_at = u.measured_at
           AND m.sleep_stage IS NOT DISTINCT FROM u.sleep_stage::sleep_stage
           AND m.external_id IS NULL
           AND m.deleted_at IS NOT NULL
           AND m.apple_health_deleted_at = m.deleted_at
        RETURNING m.id, u.i`),
    );
    for (const { id, i } of found) taken.set(i, id);
  }
  return taken;
}
