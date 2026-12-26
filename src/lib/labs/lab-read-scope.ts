/**
 * Which readings a single-marker lab read may take for a name: those of
 * exactly one marker, or none.
 *
 * A read that shows one series or quotes one value (the trajectory of
 * `get_labs`, `fetch lab:`, the lab series of the medication effect view) used
 * to take every reading whose name CONTAINED the text when no marker carried
 * it, so total, HDL and LDL cholesterol came back as one history under the
 * name of the newest row. A part of a name finds a marker only when it finds
 * one; several are ambiguous, and the caller says so.
 */
import { textContains } from "@/lib/db-like";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { resolveMarkerForRead } from "@/lib/labs/biomarker-resolve";

export type LabReadScope =
  | {
      kind: "one";
      /** `text`: only a part of the marker's name matched. */
      by: "name" | "text";
      /** The marker's rows; the caller adds the account and the live filter. */
      where: Prisma.LabResultWhereInput;
    }
  | { kind: "ambiguous"; names: string[] }
  | { kind: "none" };

/** The scope of a marker the caller already knows by id. */
export function markerScope(biomarkerId: string): LabReadScope {
  return { kind: "one", by: "name", where: { biomarkerId } };
}

interface MatchedRow {
  analyte: string;
  biomarkerId: string | null;
  biomarker?: { name: string } | null;
}

/**
 * The matched rows' markers: a linked row is its biomarker, a row from before
 * the link existed is its own printed name, case aside.
 */
function groupByMarker(
  rows: readonly MatchedRow[],
): Array<{ name: string; where: Prisma.LabResultWhereInput }> {
  const groups = new Map<
    string,
    { name: string; biomarkerId: string | null; analytes: Set<string> }
  >();
  for (const row of rows) {
    const key = row.biomarkerId ?? `analyte:${row.analyte.toLowerCase()}`;
    const group = groups.get(key);
    if (group) group.analytes.add(row.analyte);
    else {
      groups.set(key, {
        name: row.biomarker?.name ?? row.analyte,
        biomarkerId: row.biomarkerId,
        analytes: new Set([row.analyte]),
      });
    }
  }
  return [...groups.values()].map(({ name, biomarkerId, analytes }) => ({
    name,
    where: biomarkerId
      ? { biomarkerId }
      : { biomarkerId: null, analyte: { in: [...analytes] } },
  }));
}

/**
 * The one marker `name` asks for: a marker it names (its name, an alias, a
 * catalog abbreviation), else the marker of the readings printed under
 * exactly that name, else the only marker whose name contains it.
 */
export async function resolveLabReadScope(
  userId: string,
  name: string,
): Promise<LabReadScope> {
  const asked = name.trim();
  if (!asked) return { kind: "none" };
  const marker = await resolveMarkerForRead(userId, asked);
  const rows: MatchedRow[] = await prisma.labResult.findMany({
    where: {
      userId,
      deletedAt: null,
      OR: [
        ...(marker ? [{ biomarkerId: marker.id }] : []),
        { analyte: textContains(asked) },
        { biomarker: { name: textContains(asked) } },
        { biomarker: { aliases: { some: { name: textContains(asked) } } } },
      ],
    },
    distinct: ["biomarkerId", "analyte"],
    select: {
      analyte: true,
      biomarkerId: true,
      biomarker: { select: { name: true } },
    },
    orderBy: [{ analyte: "asc" }, { id: "asc" }],
  });
  if (marker && rows.some((r) => r.biomarkerId === marker.id)) {
    return markerScope(marker.id);
  }
  const lower = asked.toLowerCase();
  const printed = groupByMarker(
    rows.filter((r) => r.analyte.trim().toLowerCase() === lower),
  );
  if (printed.length === 1) {
    return { kind: "one", by: "name", where: printed[0].where };
  }
  // A marker of that name without a reading: another marker's values are no
  // answer to it.
  if (marker) return { kind: "none" };
  const groups = groupByMarker(rows);
  if (groups.length === 0) return { kind: "none" };
  if (groups.length > 1) {
    return { kind: "ambiguous", names: groups.map((g) => g.name) };
  }
  return { kind: "one", by: "text", where: groups[0].where };
}
