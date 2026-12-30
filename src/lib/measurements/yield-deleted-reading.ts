/**
 * A deleted reading gives up its instant to a live one.
 *
 * The reading key `(user, type, measured_at, source, sleep_stage)` holds for
 * deleted rows too, so a reading moved onto such an instant, or logged again
 * on it, was refused by a row nobody can see. The deleted row moves to the
 * next free millisecond instead: it stays deleted, keeps its value and its
 * external id, and undoing the deletion still brings it back. A blood pressure
 * moves whole, pulse included: an undo finds the rows of a reading by their
 * common instant.
 */
import type {
  MeasurementSource,
  MeasurementType,
  Prisma,
  SleepStage,
} from "@/generated/prisma/client";
import { BP_READING_TYPES } from "@/lib/measurements/blood-pressure-reading";

export async function yieldDeletedReading(
  tx: Prisma.TransactionClient,
  key: {
    userId: string;
    type: MeasurementType;
    source: MeasurementSource;
    sleepStage: SleepStage | null;
    measuredAt: Date;
  },
): Promise<void> {
  const { measuredAt, ...series } = key;
  const deleted = await tx.measurement.findFirst({
    where: { ...series, measuredAt, deletedAt: { not: null } },
    select: { id: true, deletedAt: true },
  });
  if (!deleted) return;
  const { userId, type, source, sleepStage } = series;
  const types = BP_READING_TYPES.includes(type) ? BP_READING_TYPES : [type];
  const reading = { userId, source, sleepStage, type: { in: types } };
  const from = measuredAt.getTime();
  const near = await tx.measurement.findMany({
    where: {
      ...reading,
      measuredAt: { gt: measuredAt, lt: new Date(from + 1_000) },
    },
    select: { measuredAt: true },
  });
  const held = new Set(near.map((row) => row.measuredAt.getTime()));
  let free = from + 1;
  while (held.has(free)) free += 1;
  // Deleted at the same moment is deleted together.
  await tx.measurement.updateMany({
    where: { ...reading, measuredAt, deletedAt: deleted.deletedAt },
    data: { measuredAt: new Date(free) },
  });
}
