/**
 * The one Vorsorge-reminder list read, shared by `GET
 * /api/measurement-reminders` and the `/care` RSC prefetch wrapper so the
 * two cannot drift in filter, order, or DTO shape — the SSR-seeded cell must
 * be byte-compatible with what the client `queryFn` gets from the wire.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import { checkupsWhere } from "@/lib/measurement-reminders/checkups-where";
import { prisma } from "@/lib/db";
import { reminderKindNotIn } from "@/lib/measurement-reminders/kind-where";
import {
  toMeasurementReminderDto,
  type MeasurementReminderDtoShape,
} from "@/lib/measurement-reminders/dto";

export async function listMeasurementReminders(
  userId: string,
  /** Kinds the caller's grant does not open; none for the owner. */
  hiddenTypes: readonly MeasurementType[] = [],
): Promise<MeasurementReminderDtoShape[]> {
  const reminders = await prisma.measurementReminder.findMany({
    where: {
      ...(await checkupsWhere(userId)),
      ...reminderKindNotIn(hiddenTypes),
    },
    // Most-urgent first; a null next-due (uncomputable / disabled) sinks
    // to the end so the actionable items float to the top.
    orderBy: [
      { nextDueAt: { sort: "asc", nulls: "last" } },
      { createdAt: "asc" },
    ],
  });
  return reminders.map(toMeasurementReminderDto);
}
