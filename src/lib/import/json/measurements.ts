/**
 * The measurement rows of a JSON import (`POST /api/import`).
 *
 * The route's schema has already bounded each row (plausible range, entry
 * instant). With an external id a row is inserted or, when the key is taken,
 * updated in place, so a re-import of the same export is idempotent; without
 * one it is a first-write-wins create with a NULL external id. The natural
 * key `(userId, type, measuredAt, source=IMPORT, sleepStage)` (NULLS NOT
 * DISTINCT) turns a second pass of the same file into skips, unless the
 * reading was deleted since: the file then brings it back. A row the
 * account already holds from another source, same type, instant, value and
 * stage, is skipped too: the file is the account's own export coming back.
 */
import { prisma } from "@/lib/db";
import type { MeasurementType } from "@/generated/prisma/client";
import { classifyExternalId } from "@/lib/validations/external-id";
import { encryptNote } from "@/lib/crypto/note-cipher";
import { isP2002, isP2025 } from "@/lib/prisma-errors";
import { revivalColumns } from "@/lib/sync/tombstone-repost";
import { PapNights } from "@/lib/sleep/pap-night-store";
import { isPapType } from "@/lib/sleep/pap-nights";
import { isStorableTimeZone } from "@/lib/tz/reading-zone";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import { zonesKnownToPostgres } from "@/lib/tz/reading-zone-sql";

import type { JsonImportMeasurement } from "./schema";
import type { JsonImportTally } from "./tally";

export type { JsonImportMeasurement } from "./schema";

/**
 * A reading's own columns beyond its value: what the reading says, carried
 * whole so a range keeps its bounds, a sleep row its stage and an ECG its
 * verdict. Every arm of the write states them, so a re-import of the same
 * file puts back what an edit in between changed. A zone the server cannot
 * read is stored as null, as the batch route stores it.
 */
function readingColumns(
  m: JsonImportMeasurement,
  storableZones: ReadonlySet<string>,
) {
  return {
    value: m.value,
    valueMin: m.valueMin ?? null,
    valueMax: m.valueMax ?? null,
    unit: m.unit,
    measuredAt: m.measuredAt,
    glucoseContext: m.glucoseContext ?? null,
    sleepStage: m.sleepStage ?? null,
    rhythmClassification: m.rhythmClassification ?? null,
    deviceType: m.deviceType ?? null,
    recordingMethod: m.recordingMethod ?? null,
    timeZone:
      m.timeZone !== undefined && storableZones.has(m.timeZone)
        ? m.timeZone
        : null,
    notes: null,
    notesEncrypted: encryptNote(m.notes || null),
  };
}

/** Instants per lookup: well under Postgres's bind-parameter cap. */
const LOOKUP_CHUNK = 1_000;

function readingKey(r: {
  type: string;
  measuredAt: Date;
  value: number;
  sleepStage?: string | null;
}): string {
  return `${r.type}|${r.measuredAt.getTime()}|${r.value}|${r.sleepStage ?? ""}`;
}

/**
 * The readings the account already holds under another source that a row
 * without an external id would repeat. Importing an account's own export
 * back into it wrote every manual and synced reading a second time, as an
 * IMPORT copy beside the original, because the natural key includes the
 * source.
 */
async function heldElsewhere(
  userId: string,
  rows: JsonImportMeasurement[],
): Promise<Set<string>> {
  const held = new Set<string>();
  const byType = new Map<string, Date[]>();
  for (const m of rows) {
    if (m.externalId !== undefined && !isPapType(m.type)) continue;
    const list = byType.get(m.type) ?? [];
    list.push(m.measuredAt);
    byType.set(m.type, list);
  }
  for (const [type, instants] of byType) {
    for (let i = 0; i < instants.length; i += LOOKUP_CHUNK) {
      const found = await prisma.measurement.findMany({
        where: {
          userId,
          type: type as MeasurementType,
          source: { not: "IMPORT" },
          deletedAt: null,
          measuredAt: { in: instants.slice(i, i + LOOKUP_CHUNK) },
        },
        select: { type: true, measuredAt: true, value: true, sleepStage: true },
      });
      for (const row of found) held.add(readingKey(row));
    }
  }
  return held;
}

export interface ImportedMeasurements {
  /**
   * Each `(type, measuredAt)` written, so the persistent rollup tier is
   * re-folded at the end. The import path once bypassed the rollup write
   * hook entirely, so a restore left the `source=rollup` chart paths
   * under-counting the imported days until the next worker boot re-ran the
   * backfill.
   */
  touched: Array<{ type: MeasurementType; measuredAt: Date }>;
  /** The rows this import inserted (not the ones it updated in place). */
  inserted: Array<{ id: string; type: MeasurementType; measuredAt: Date }>;
}

/**
 * Write `rows` for `userId`, counting into `tally`. Stops at the first
 * write that fails for any reason other than a duplicate, and marks the
 * tally failed.
 */
export async function importJsonMeasurements(
  userId: string,
  rows: JsonImportMeasurement[],
  tally: JsonImportTally,
): Promise<ImportedMeasurements> {
  const touched: ImportedMeasurements["touched"] = [];
  const inserted: ImportedMeasurements["inserted"] = [];
  // Checked against Postgres too: the SQL readers hand the zone to
  // `AT TIME ZONE`, which refuses a name only the runtime knows.
  const storableZones = await zonesKnownToPostgres(prisma, [
    ...new Set(
      rows.flatMap((m) =>
        m.timeZone !== undefined && isStorableTimeZone(m.timeZone)
          ? [m.timeZone]
          : [],
      ),
    ),
  ]);
  const held = await heldElsewhere(userId, rows);
  const readingOf = (m: JsonImportMeasurement) => ({
    type: m.type,
    source: "IMPORT",
    measuredAt: m.measuredAt,
    timeZone: readingColumns(m, storableZones).timeZone,
  });
  const nights = rows.some((m) => isPapType(m.type))
    ? await PapNights.load(
        prisma,
        userId,
        await resolveUserTimezone(userId),
        rows.map(readingOf),
      )
    : null;
  for (const m of rows) {
    // A sleep apnea figure is keyed on its night, whatever id the file gives.
    const night = isPapType(m.type) ? nights?.resolve(readingOf(m)) : undefined;
    const externalId = night?.externalId ?? m.externalId;
    if ((externalId === undefined || night) && held.has(readingKey(m))) {
      tally.stats.skipped++;
      continue;
    }
    // The `(userId, type, source, externalId)` upsert key is only
    // idempotent while the id is STABLE; an id that rotates between
    // exports re-imports as a fresh row every time. Skipped per entry,
    // like every other rejected row in this importer.
    const unstable =
      externalId === undefined ? null : classifyExternalId(externalId);
    if (unstable) {
      tally.unstableShapes.push(unstable);
      tally.stats.skipped++;
      continue;
    }
    try {
      // `measuredAt` is already a `Date` (validateEntryInstant transform).
      const measuredAt = m.measuredAt;
      const columns = readingColumns(m, storableZones);
      if (night) {
        columns.timeZone = night.timeZone;
        nights?.add(readingOf(m), night);
      }
      if (externalId) {
        // INSERT ... RETURNING is the only insertion proof. A concurrent
        // importer can win this key after any existence probe, so attempt
        // the insert first and update only when the statement returns no row.
        const created = await prisma.measurement.createManyAndReturn({
          data: [
            {
              userId,
              type: m.type,
              source: "IMPORT",
              externalId,
              ...columns,
            },
          ],
          skipDuplicates: true,
          select: { id: true, type: true, measuredAt: true },
        });
        const row = created[0];
        if (row) {
          inserted.push(row);
        } else {
          // A pre-existing row or a raced insert owns the key. Preserve
          // idempotent re-import semantics without classifying this update
          // as an arrival.
          try {
            await prisma.measurement.update({
              where: {
                userId_type_source_externalId: {
                  userId,
                  type: m.type,
                  source: "IMPORT",
                  externalId,
                },
              },
              // The person's own file brings a reading they deleted back
              // (`personDeletionHolds`), as every import path does.
              data: {
                ...columns,
                // A night keeps the person's note when the file has none.
                ...(night && !m.notes
                  ? { notes: undefined, notesEncrypted: undefined }
                  : {}),
                ...revivalColumns("file-import"),
              },
            });
          } catch (err) {
            if (isP2025(err)) {
              tally.stats.skipped++;
              continue;
            }
            throw err;
          }
        }
      } else {
        const row = await prisma.measurement.create({
          data: {
            userId,
            type: m.type,
            source: "IMPORT",
            ...columns,
          },
          select: { id: true, type: true, measuredAt: true },
        });
        inserted.push(row);
      }
      touched.push({ type: m.type as MeasurementType, measuredAt });
      tally.stats.measurements++;
    } catch (err) {
      if (isP2002(err)) {
        // The instant is taken. By a deleted reading, the file brings it
        // back, as it does one with an external id; by a live one, the row
        // is a repeat.
        const { count } = m.externalId
          ? { count: 0 }
          : await prisma.measurement.updateMany({
              where: {
                userId,
                type: m.type,
                source: "IMPORT",
                measuredAt: m.measuredAt,
                sleepStage: m.sleepStage ?? null,
                deletedAt: { not: null },
              },
              data: {
                ...readingColumns(m, storableZones),
                ...revivalColumns("file-import"),
                syncVersion: { increment: 1 },
              },
            });
        if (count === 0) {
          tally.stats.skipped++;
          continue;
        }
        touched.push({
          type: m.type as MeasurementType,
          measuredAt: m.measuredAt,
        });
        tally.stats.measurements++;
        continue;
      }
      tally.writeFailed = true;
      break;
    }
  }
  return { touched, inserted };
}
