/**
 * The allergies section of a day (`allergies` in `DAY_SECTION_KEYS`), read
 * like the other record sections of `./records.ts`.
 */
import { prisma } from "@/lib/db";
import { pageHref } from "@/lib/links/hrefs";
import { dateOnlyWindow } from "@/lib/tz/date-only";

import type { DayEvent } from "./contract";
import type { DayFrame, SectionPart } from "./records";

/** The allergies whose onset is that day. */
export async function allergiesPart(frame: DayFrame): Promise<SectionPart> {
  const rows = await prisma.allergy.findMany({
    where: {
      userId: frame.userId,
      deletedAt: null,
      onsetAt: dateOnlyWindow(frame.day),
    },
    select: { id: true, substance: true, severity: true },
  });
  return {
    running: [],
    events: rows.map((row): DayEvent => ({
      docs: [],
      note: null,
      at: null, // a date without a time of day
      kind: "allergyOnset",
      section: "allergies",
      id: row.id,
      title: row.substance,
      meta: row.severity,
      href: pageHref("profile"),
    })),
  };
}
