/**
 * The check-ups section of a day (`checkups` in `DAY_SECTION_KEYS`), read like
 * the other record sections of `./records.ts`.
 */
import { prisma } from "@/lib/db";
import { CARE_WIRE_PATH } from "@/lib/encounters/visit-links";
import { reminderKindNotIn } from "@/lib/measurement-reminders/kind-where";

import type { DayEvent } from "./contract";
import type { DayFrame, SectionPart } from "./records";

/**
 * The check-ups completed that day. One that watches a kind of measurement
 * the grant does not open stays out: its completion is the date of the value.
 */
export async function checkupsPart(frame: DayFrame): Promise<SectionPart> {
  const rows = await prisma.measurementReminderEvent.findMany({
    where: {
      userId: frame.userId,
      kind: "SATISFIED",
      occurredAt: { gte: frame.dayStart, lt: frame.dayEnd },
      reminder: {
        deletedAt: null,
        origin: "VORSORGE",
        ...reminderKindNotIn(frame.hiddenTypes),
      },
    },
    select: {
      id: true,
      occurredAt: true,
      reminder: { select: { id: true, label: true } },
    },
    orderBy: { occurredAt: "asc" },
  });
  return {
    running: [],
    events: rows.map((row): DayEvent => ({
      docs: [],
      note: null,
      meta: null,
      at: row.occurredAt.toISOString(),
      kind: "checkup",
      section: "checkups",
      id: row.id,
      title: row.reminder.label,
      href: CARE_WIRE_PATH,
    })),
  };
}
