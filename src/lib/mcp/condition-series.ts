/**
 * The treatment series a condition is treated by, as `fetch` on a condition
 * lists them: each series' title and first day, in start order. A series is
 * visits, so it carries no module gate of its own; the condition's own gate
 * has already been asked by the caller. The title is the person's own words:
 * scrubbed in the structured field, fenced in the sentence.
 */
import { prisma } from "@/lib/db";
import { fenceUserText, scrubFenceMarkers } from "@/lib/ai/coach/data-fence";
import { decryptSeriesText } from "@/lib/treatment-series/dto";
import { dateOnlyKey } from "@/lib/tz/date-only";

import { MAX_LINKS } from "./record-links";

export interface ConditionSeries {
  /** The prose line, or null when no live series names the condition. */
  sentence: string | null;
  items: Array<{ title: string | null; startsOn: string }>;
}

export async function conditionSeries(
  userId: string,
  episodeId: string,
): Promise<ConditionSeries> {
  const rows = await prisma.treatmentSeries.findMany({
    where: { userId, deletedAt: null, conditionLinks: { some: { episodeId } } },
    orderBy: [{ startsOn: "asc" }, { id: "asc" }],
    take: MAX_LINKS,
    select: { titleEncrypted: true, startsOn: true },
  });
  const read = rows.map((row) => ({
    title: decryptSeriesText(row.titleEncrypted, "title"),
    startsOn: dateOnlyKey(row.startsOn),
  }));
  const named = read.map(
    (row) =>
      `${row.title ? fenceUserText(row.title) : "untitled"} (since ${row.startsOn})`,
  );
  return {
    sentence:
      named.length > 0 ? `Treatment series: ${named.join("; ")}.` : null,
    items: read.map((row) => ({
      title: row.title ? scrubFenceMarkers(row.title) : null,
      startsOn: row.startsOn,
    })),
  };
}
