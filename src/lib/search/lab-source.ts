/**
 * Lab markers in the record search: one candidate per marker, named as the
 * labs page names it. It is found by that name, by its aliases and by every
 * name a report printed for one of its readings; a reading without a marker
 * stands under its printed name.
 */
import { prisma } from "@/lib/db";
import { labHref } from "@/lib/links/hrefs";
import { userDayKey } from "@/lib/tz/format";

import { WEIGHT, type SearchCandidate } from "./match";

export interface SearchLabMarker {
  biomarkerId: string | null;
  name: string;
  /** The other names it may be asked for by. */
  otherNames: string[];
  latest: Date | null;
}

/** The record's markers, newest reading first; at most `take` name rows. */
export async function readLabMarkers(
  userId: string,
  take: number,
): Promise<SearchLabMarker[]> {
  const rows = await prisma.labResult.groupBy({
    by: ["biomarkerId", "analyte"],
    where: { userId, deletedAt: null },
    _max: { takenAt: true },
    orderBy: { _max: { takenAt: "desc" } },
    take,
  });
  const ids = rows.flatMap((row) => row.biomarkerId ?? []);
  const biomarkers =
    ids.length === 0
      ? []
      : await prisma.biomarker.findMany({
          where: { userId, id: { in: ids } },
          select: { id: true, name: true, aliases: { select: { name: true } } },
        });
  const byId = new Map(biomarkers.map((b) => [b.id, b]));
  const markers = new Map<string, SearchLabMarker>();
  for (const row of rows) {
    const linked = row.biomarkerId ? byId.get(row.biomarkerId) : undefined;
    const key = linked ? `marker:${linked.id}` : `name:${row.analyte}`;
    const held = markers.get(key);
    if (held) {
      held.otherNames.push(row.analyte);
      continue;
    }
    markers.set(key, {
      biomarkerId: linked?.id ?? null,
      name: linked?.name ?? row.analyte,
      otherNames: linked
        ? [row.analyte, ...linked.aliases.map((alias) => alias.name)]
        : [],
      latest: row._max.takenAt,
    });
  }
  return [...markers.values()];
}

/** One marker as a search candidate; whether it is a hit is the caller's. */
export function labMarkerCandidate(
  marker: SearchLabMarker,
  timezone: string,
): SearchCandidate {
  const recordId = marker.biomarkerId ?? marker.name;
  const path = labHref({
    biomarkerId: marker.biomarkerId,
    analyte: marker.name,
  });
  const others = [...new Set(marker.otherNames)].filter(
    (name) => name !== marker.name,
  );
  return {
    id: `labAnalyte:${recordId}`,
    title: marker.name,
    url: path,
    kindOrder: 0,
    date: marker.latest?.getTime() ?? null,
    fields: [
      { text: marker.name, weight: WEIGHT.primary },
      ...others.map((text) => ({ text, weight: WEIGHT.secondary })),
    ],
    hit: {
      kind: "lab",
      recordId,
      title: marker.name,
      context: [],
      day: marker.latest ? userDayKey(marker.latest, timezone) : null,
      path,
    },
  };
}
