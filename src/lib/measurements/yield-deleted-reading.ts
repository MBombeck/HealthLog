/**
 * A deleted reading gives up its instant to a live one.
 *
 * The reading key `(user, type, measured_at, source, sleep_stage)` holds for
 * deleted rows too, so a reading moved onto such an instant, or logged again
 * on it, was refused by a row nobody can see. The deleted row moves to the
 * next free millisecond instead: it stays deleted, keeps its value and its
 * external id, and undoing the deletion still brings it back.
 */
import type {
  MeasurementSource,
  MeasurementType,
  Prisma,
  SleepStage,
} from "@/generated/prisma/client";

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
    select: { id: true },
  });
  if (!deleted) return;
  const from = measuredAt.getTime();
  const near = await tx.measurement.findMany({
    where: {
      ...series,
      measuredAt: { gt: measuredAt, lt: new Date(from + 1_000) },
    },
    select: { measuredAt: true },
  });
  const held = new Set(near.map((row) => row.measuredAt.getTime()));
  let free = from + 1;
  while (held.has(free)) free += 1;
  await tx.measurement.update({
    where: { id: deleted.id },
    data: { measuredAt: new Date(free) },
  });
}
