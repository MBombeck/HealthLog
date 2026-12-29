/** What one prepared entry of the batch is stored as. */
import type { MeasurementType, Prisma } from "@/generated/prisma/client";

import { isStatsExternalId, type PreparedEntry } from "./entries";

/** The reconciler's input for one prepared row. */
export function desiredFor(userId: string, p: PreparedEntry) {
  const statsRow = isStatsExternalId(p.row.externalId as string);
  return {
    userId,
    type: p.row.type as MeasurementType,
    value: p.row.value as number,
    valueMin: p.row.valueMin as number | null,
    valueMax: p.row.valueMax as number | null,
    unit: p.row.unit as string,
    source: p.row.source as Prisma.MeasurementUncheckedCreateInput["source"],
    measuredAt: p.row.measuredAt as Date,
    externalId: p.row.externalId as string,
    externalSourceVersion: p.row.externalSourceVersion as string | null,
    glucoseContext: p.row
      .glucoseContext as Prisma.MeasurementUncheckedCreateInput["glucoseContext"],
    sleepStage: p.row
      .sleepStage as Prisma.MeasurementUncheckedCreateInput["sleepStage"],
    rhythmClassification: p.row
      .rhythmClassification as Prisma.MeasurementUncheckedCreateInput["rhythmClassification"],
    deviceType: p.row.deviceType as string | null,
    timeZone: p.row.timeZone as string | null,
    aggregationProvenance: statsRow ? ("HEALTHKIT_STATISTICS" as const) : null,
    ...(statsRow
      ? { statsComputedAt: (p.row.statsComputedAt as Date | null) ?? null }
      : {}),
    ...(p.row.recordingMethod
      ? { recordingMethod: p.row.recordingMethod }
      : {}),
    // Only a bridge row names its token (#1272); a phone row leaves the
    // column as it is.
    ...(p.row.ingestTokenId
      ? { ingestTokenId: p.row.ingestTokenId as string }
      : {}),
  };
}
