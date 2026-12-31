/**
 * The ECG recordings on the doctor report: when each was made, the result the
 * device reported and its mean heart rate, newest first. The result is the
 * device's, passed through as on the ECG page; HealthLog reads nothing out of
 * a strip, and the strip itself is not part of the report.
 */
import { prisma } from "@/lib/db";
import type { EcgClassification } from "@/lib/insights/ecg-classification";

/** The newest recordings a report carries; a cut is named on it. */
const MAX_RECORDINGS = 50;

export interface EcgReport {
  recordings: Array<{
    recordedAt: string;
    /** The device's verdict; null when it reported none. */
    result: EcgClassification;
    averageHeartRate: number | null;
  }>;
  /** Set when the window holds more recordings than are listed. */
  truncation: { total: number; included: number } | null;
}

/** An ECG row holds one of the three device verdicts or none. */
function ecgResult(value: string | null): EcgClassification {
  return value === "IRREGULAR" ||
    value === "NOT_DETECTED" ||
    value === "INCONCLUSIVE"
    ? value
    : null;
}

export async function loadReportEcg(
  userId: string,
  start: Date,
  end: Date,
): Promise<EcgReport | null> {
  const where = { userId, recordedAt: { gte: start, lte: end } };
  const rows = await prisma.ecgRecording.findMany({
    where,
    orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
    take: MAX_RECORDINGS + 1,
    select: {
      recordedAt: true,
      rhythmClassification: true,
      averageHeartRate: true,
    },
  });
  if (rows.length === 0) return null;
  const shown = rows.slice(0, MAX_RECORDINGS);
  return {
    recordings: shown.map((row) => ({
      recordedAt: row.recordedAt.toISOString(),
      result: ecgResult(row.rhythmClassification),
      averageHeartRate: row.averageHeartRate,
    })),
    truncation:
      rows.length > shown.length
        ? {
            total: await prisma.ecgRecording.count({ where }),
            included: shown.length,
          }
        : null,
  };
}
