/**
 * The nights of the sleep apnea figures, each once.
 *
 * A night two sources reported counts once, with the value of the source the
 * person's order puts first (`sleepApnea`; the hand entry by default). The
 * SQL readers make that pick per UTC day, which is right for a reading but
 * not for a night: a value typed in at eight in the evening in New York lies
 * on the next UTC day, away from the one the device's script sent in the
 * morning. Here the night is the key both rows carry.
 */
import { prisma } from "@/lib/db";
import type { MeasurementType } from "@/generated/prisma/client";
import {
  pickCanonicalSourceRows,
  type SourcePickerRow,
} from "@/lib/analytics/source-priority";
import type { DataPoint } from "@/lib/analytics/trends";
import { PAP_TYPES } from "@/lib/sleep/pap-nights";
import { readingDayKey } from "@/lib/tz/reading-zone";

interface NightRow extends SourcePickerRow {
  type: MeasurementType;
  value: number;
  timeZone: string | null;
}

/** One point per night of one type, oldest first. */
export function papNightPoints(
  rows: readonly NightRow[],
  tz: string,
  priorityJson: unknown,
): DataPoint[] {
  return pickCanonicalSourceRows(
    rows,
    "sleepApnea",
    priorityJson,
    (at, row) => row.externalId ?? readingDayKey(at, row.timeZone, tz),
  )
    .canonicalRows.map((row) => ({ date: row.measuredAt, value: row.value }))
    .sort((a, b) => a.date.getTime() - b.date.getTime());
}

/**
 * Every night of the account, by type. A few rows a night, so the whole
 * history is one short read; asked only for an account that has the figures.
 */
export async function readPapNightPoints(
  userId: string,
  tz: string,
  priorityJson: unknown,
): Promise<Map<MeasurementType, DataPoint[]>> {
  const rows = await prisma.measurement.findMany({
    where: { userId, type: { in: [...PAP_TYPES] }, deletedAt: null },
    select: {
      type: true,
      value: true,
      measuredAt: true,
      source: true,
      deviceType: true,
      ingestTokenId: true,
      externalId: true,
      timeZone: true,
    },
    orderBy: [{ measuredAt: "asc" }, { id: "asc" }],
  });
  const byType = new Map<MeasurementType, typeof rows>();
  for (const row of rows) {
    const list = byType.get(row.type);
    if (list) list.push(row);
    else byType.set(row.type, [row]);
  }
  return new Map(
    [...byType].map(([type, list]) => [
      type,
      papNightPoints(list, tz, priorityJson),
    ]),
  );
}
