/**
 * The labs section of a day (`labs` in `DAY_SECTION_KEYS`), read like the
 * other record sections of `./records.ts`.
 */
import { prisma } from "@/lib/db";
import { formatRecordedNumber } from "@/lib/format/recorded-number";
import { withUnit } from "@/lib/format/unit-join";
import { withMarkerUnits } from "@/lib/labs/biomarker-units";
import { labUnitDisplay } from "@/lib/labs/dimensionless";
import { labMarkerName } from "@/lib/labs/marker-name";
import { LAB_READING_SELECT, resolveLabReading } from "@/lib/labs/serialise";
import { labHref } from "@/lib/links/hrefs";

import type { DayEvent } from "./contract";
import { openText } from "./open-text";
import type { DayFrame, SectionPart } from "./records";

const { biomarker: MARKER_RELATION, ...READING_COLUMNS } = LAB_READING_SELECT;

/**
 * The lab readings taken that day, each with the figure the labs list shows:
 * on its marker's scale where the stored unit converts. The markers are read
 * in a second query only when a reading names one, so a day without lab
 * readings costs one statement.
 */
export async function labsPart(frame: DayFrame): Promise<SectionPart> {
  const rows = await prisma.labResult.findMany({
    where: {
      userId: frame.userId,
      deletedAt: null,
      takenAt: { gte: frame.dayStart, lt: frame.dayEnd },
    },
    select: {
      ...READING_COLUMNS,
      id: true,
      takenAt: true,
      noteEncrypted: true,
    },
    orderBy: [{ takenAt: "asc" }, { analyte: "asc" }],
  });
  const markerIds = [...new Set(rows.flatMap((row) => row.biomarkerId ?? []))];
  const markers =
    markerIds.length === 0
      ? []
      : await prisma.biomarker.findMany({
          where: { userId: frame.userId, id: { in: markerIds } },
          select: MARKER_RELATION.select,
        });
  const markerById = new Map(markers.map((marker) => [marker.id, marker]));
  const linked = await withMarkerUnits(
    prisma,
    frame.userId,
    rows.map((row) => ({
      ...row,
      biomarker: markerById.get(row.biomarkerId ?? "") ?? null,
    })),
  );
  return {
    running: [],
    events: linked.map((row): DayEvent => {
      const reading = resolveLabReading(row, row.biomarker);
      return {
        meta:
          reading.value !== null
            ? // Every recorded digit, minus a converted reading's float noise.
              withUnit(
                formatRecordedNumber(
                  reading.value,
                  // eslint-disable-next-line healthlog/no-unlocalised-decimal -- the day contract's meta is wire text; the lab figure keeps the notation it was stored in
                  (v, digits) => v.toFixed(digits),
                  reading.sourceValue,
                ),
                labUnitDisplay(reading.unit),
              )
            : reading.valueText,
        ...(reading.unitMissing ? { unitMissing: true } : {}),
        note: openText(row.noteEncrypted, "lab note"),
        docs: [],
        at: row.takenAt.toISOString(),
        kind: "labResult",
        section: "labs",
        id: row.id,
        title: labMarkerName(row),
        href: labHref(row),
      };
    }),
  };
}
