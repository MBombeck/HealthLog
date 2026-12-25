/**
 * The one Vorsorge-reminder list read, shared by `GET
 * /api/measurement-reminders` and the `/care` RSC prefetch wrapper so the
 * two cannot drift in filter, order, or DTO shape — the SSR-seeded cell must
 * be byte-compatible with what the client `queryFn` gets from the wire.
 */
import { checkupsWhere } from "@/lib/measurement-reminders/checkups-where";
import { prisma } from "@/lib/db";
import {
  toMeasurementReminderDto,
  type MeasurementReminderDtoShape,
} from "@/lib/measurement-reminders/dto";

export async function listMeasurementReminders(
  userId: string,
): Promise<MeasurementReminderDtoShape[]> {
  const reminders = await prisma.measurementReminder.findMany({
    where: await checkupsWhere(userId),
    // Most-urgent first; a null next-due (uncomputable / disabled) sinks
    // to the end so the actionable items float to the top.
    orderBy: [
      { nextDueAt: { sort: "asc", nulls: "last" } },
      { createdAt: "asc" },
    ],
  });
  return reminders.map(toMeasurementReminderDto);
}
