/**
 * How the reconciler finds the stored rows an entry may answer to: the
 * columns it reads, the keys of a row's two identities, and the read of the
 * rows at a batch's instants.
 */
import type {
  Measurement,
  Prisma as PrismaTypes,
} from "@/generated/prisma/client";
import type { ExternalMeasurementWrite } from "@/lib/measurements/reconcile-contract";
import {
  TOKEN_HOLDER_SELECT,
  WRITTEN_COLUMNS,
} from "@/lib/measurements/reconcile-rules";

export const rowSelect = {
  id: true,
  userId: true,
  type: true,
  source: true,
  measuredAt: true,
  sleepStage: true,
  externalId: true,
  deletedAt: true,
  appleHealthDeletedAt: true,
  deletedByPersonAt: true,
  aggregationProvenance: true,
  statsComputedAt: true,
} satisfies PrismaTypes.MeasurementSelect;

/** `rowSelect` plus every column an overwrite writes. */
export const writtenSelect = { ...rowSelect, ...WRITTEN_COLUMNS };
/** `writtenSelect` plus whether the row's token can still write. */
export const storedSelect = { ...writtenSelect, ...TOKEN_HOLDER_SELECT };

export type StoredRow = PrismaTypes.MeasurementGetPayload<{
  select: typeof storedSelect;
}>;

export function externalKey(row: {
  userId: string;
  type: Measurement["type"];
  source?: Measurement["source"];
  externalId: string | null;
}): string {
  return JSON.stringify([row.userId, row.type, row.source, row.externalId]);
}

export function naturalKey(
  row: Pick<
    ExternalMeasurementWrite,
    "userId" | "type" | "source" | "measuredAt" | "sleepStage"
  >,
): string {
  return JSON.stringify([
    row.userId,
    row.type,
    row.source,
    row.measuredAt.getTime(),
    row.sleepStage ?? null,
  ]);
}

/**
 * The stored rows at the entries' instants, by natural key, for the entries
 * whose external id no row holds: the same reading under another id, as an
 * Apple Health export stored it before the phone sent it (#2174).
 *
 * A row whose own external id another entry of the batch names is left out.
 * Which of the two entries gets it depends on their order, so both go
 * through the reconciler.
 */
export async function readRowsAtInstants(
  tx: PrismaTypes.TransactionClient,
  userId: string,
  entries: readonly Entry[],
  batchExternalKeys: ReadonlySet<string>,
) {
  if (entries.length === 0) return new Map<string, never>();
  const rows = await tx.measurement.findMany({
    where: {
      userId,
      type: { in: [...new Set(entries.map((e) => e.desired.type))] },
      source: { in: [...new Set(entries.map((e) => e.desired.source!))] },
      measuredAt: { in: entries.map((e) => e.desired.measuredAt) },
    },
    select: writtenSelect,
  });
  return new Map(
    rows
      .filter((row) => !batchExternalKeys.has(externalKey(row)))
      .map((row) => [naturalKey(row), row]),
  );
}

export type Entry = { desired: ExternalMeasurementWrite; index: number };
