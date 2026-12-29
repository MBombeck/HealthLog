/** What a reader selects beside `analyte` to name a reading by its marker. */
export const LAB_MARKER_NAME_SELECT = { select: { name: true } } as const;

/**
 * The name a reading goes by: its marker's, or for a reading without one the
 * name its report printed. Renaming a marker changes only the marker, and a
 * merge leaves the printed name on the reading, so `analyte` alone is what the
 * report said and not what the person calls it (`resolveLabFields`, which
 * settles unit and range as well, follows the same rule).
 */
export function labMarkerName(row: {
  analyte: string;
  biomarker: { name: string } | null;
}): string {
  return row.biomarker?.name ?? row.analyte;
}

/** What a link to a reading selects, and `labLinkLabel` reads. */
export const LAB_LINK_SELECT = {
  id: true,
  analyte: true,
  panel: true,
  takenAt: true,
  biomarker: { select: { name: true, panel: true } },
} as const;

/** A linked reading in words: its panel and its name, the marker's first. */
export function labLinkLabel(row: Record<string, unknown>): string {
  const reading = row as {
    analyte: string;
    panel: string | null;
    biomarker: { name: string; panel: string | null } | null;
  };
  const panel = (reading.biomarker ?? reading).panel;
  const name = labMarkerName(reading);
  return panel ? `${panel} · ${name}` : name;
}
