/**
 * The person's own symptoms on the doctor report: one row per symptom logged
 * inside the window, when the `SYMPTOMS` leaf and the `illness` module admit
 * them. Built-in ones an Apple Health sample created count like named ones,
 * and a symptom hidden from the quick entry keeps its history here, as on the
 * day view and the timeline. The note on an occurrence is not read, the same
 * stance as the illness journal.
 */
import { prisma } from "@/lib/db";
import { mean } from "@/lib/stats/central";
import { decryptSymptomText } from "@/lib/symptoms/server";
import { symptomDayPeaks } from "@/lib/timeline/symptom-series";
import { userDayKey } from "@/lib/tz/format";

export interface SymptomReportRow {
  /** The name as the person wrote it; null when it cannot be decrypted. */
  label: string | null;
  /** Occurrences logged in the window. */
  count: number;
  /** Local days with at least one of them. */
  days: number;
  /** Mean and highest severity of the occurrences, 0 to 10. */
  avgIntensity: number;
  maxIntensity: number;
  lastOccurredAt: string;
}

export async function loadReportSymptoms(
  userId: string,
  start: Date,
  end: Date,
  tz: string,
): Promise<SymptomReportRow[] | null> {
  const rows = await prisma.symptomEvent.findMany({
    where: {
      userId,
      deletedAt: null,
      occurredAt: { gte: start, lte: end },
    },
    orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
    select: {
      definitionId: true,
      occurredAt: true,
      intensity: true,
      definition: { select: { labelEncrypted: true } },
    },
  });
  if (rows.length === 0) return null;
  const window = { from: userDayKey(start, tz), to: userDayKey(end, tz), tz };
  const byDefinition = Map.groupBy(rows, (row) => row.definitionId);
  return (
    [...byDefinition.values()]
      .map((events) => ({
        label: decryptSymptomText(events[0].definition.labelEncrypted, "label"),
        count: events.length,
        days: symptomDayPeaks(events, window).size,
        avgIntensity: mean(events.map((e) => e.intensity)) ?? 0,
        maxIntensity: events.reduce((a, e) => Math.max(a, e.intensity), 0),
        lastOccurredAt: events[events.length - 1].occurredAt.toISOString(),
      }))
      // The most frequent first; the read's order settles a tie.
      .sort((a, b) => b.count - a.count)
  );
}
