/**
 * The home blood pressure weeks' slice of the backup payload schema, beside
 * its export and restore. Loaded only through `src/lib/validations/backup.ts`.
 */
import { z } from "zod/v4";

import { isoDateTime } from "@/lib/export/backup-schema-kit";
import { isCalendarDateKey } from "@/lib/tz/date-only";
import { isValidTimezone } from "@/lib/tz/format";

/** Only the start's own answers: nothing worked out travels. */
export const bpHomeWeekBackupSchema = z.object({
  id: z.string().min(1),
  startDay: z.string().refine(isCalendarDateKey),
  plannedDays: z.number().int().min(1).max(7),
  timeZone: z.string().refine(isValidTimezone),
  zoneChanges: z.array(
    z.object({
      at: isoDateTime,
      timeZone: z.string().refine(isValidTimezone),
    }),
  ),
  morningHour: z.number().int().min(0).max(23),
  eveningHour: z.number().int().min(0).max(23),
  reminders: z.boolean(),
  cancelledAt: isoDateTime.nullable(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime.optional(),
});
