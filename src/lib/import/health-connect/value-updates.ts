/** Changed readings of a re-sent record onto their stored rows, beside `sink.ts`. */
import type { PrismaClient } from "@/generated/prisma/client";
import { underMeasurementLock } from "@/lib/export/restore-lock";

/** A stored row's new value, for {@link updateValues}. */
export interface ValueChange {
  id: string;
  value: number;
  valueMin: number | null;
  valueMax: number | null;
}

/** Rows per value-update statement. */
const VALUE_UPDATE_ROWS = 500;

/**
 * Move every changed row to its new value in one statement per
 * {@link VALUE_UPDATE_ROWS}, as column arrays, rather than one round trip per
 * row: a re-sent week of hourly means whose values moved took about four
 * milliseconds a row that way, seconds for one batch. Each row's
 * `sync_version` moves by one, and `updated_at` is stamped from the client
 * clock as Prisma's `@updatedAt` stamps it (raw SQL bypasses it), since the
 * phone's delta feed pages on both. Every value travels as a bound parameter;
 * the statement text is fixed. Each statement runs under the account's
 * measurement lock.
 */
export async function updateValues(
  prisma: PrismaClient,
  userId: string,
  changes: readonly ValueChange[],
): Promise<void> {
  if (changes.length === 0) return;
  const now = new Date().toISOString();
  for (let at = 0; at < changes.length; at += VALUE_UPDATE_ROWS) {
    const chunk = changes.slice(at, at + VALUE_UPDATE_ROWS);
    await underMeasurementLock(prisma, userId, (tx) =>
      tx.$executeRawUnsafe(
        `UPDATE measurements AS m
            SET value = u.value,
                value_min = u.value_min,
                value_max = u.value_max,
                sync_version = m.sync_version + 1,
                updated_at = $6::timestamp(3)
           FROM unnest($2::text[], $3::float8[], $4::float8[], $5::float8[])
                AS u(id, value, value_min, value_max)
          WHERE m.id = u.id
            AND m.user_id = $1`,
        userId,
        chunk.map((c) => c.id),
        chunk.map((c) => c.value),
        chunk.map((c) => c.valueMin),
        chunk.map((c) => c.valueMax),
        now,
      ),
    );
  }
}
