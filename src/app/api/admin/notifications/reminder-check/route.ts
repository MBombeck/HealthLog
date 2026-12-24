import type { NextRequest } from "next/server";

import { prisma } from "@/lib/db";
import { apiHandler, requireAdmin } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import {
  apiSuccess,
  returnAllZodIssues,
  safeJson,
  isJsonContentType,
} from "@/lib/api-response";
import { adminReminderCheckSchema } from "@/lib/validations/notifications";
import { parseScheduleRecurrence } from "@/lib/medication-schedule";
import { getUserTodayBounds, getDayOfWeekInTz } from "@/lib/tz/local-day";
import { TRACKED_INTAKE_WHERE } from "@/lib/medications/intake-tracking";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import type { Locale } from "@/lib/i18n/config";
import { resolveServerLocale } from "@/lib/i18n/server-locale";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { isoWeekdayOf, weekdayName } from "@/lib/i18n/weekdays";
import { MEDICATION_SCHEDULE_ORDER } from "@/lib/medications/read-order";

export const dynamic = "force-dynamic";

function parseTimeToMinutes(value: string): number {
  const [h, m] = value.split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  // Normalize "24:00" → "00:00" (some ICU builds emit that for midnight).
  const hours = h === 24 ? 0 : h;
  return hours * 60 + m;
}

/** A `getDay()` value (0 = Sunday) as a short day name in the reader's language. */
function dayLabel(locale: Locale, jsDay: number): string {
  return weekdayName(locale, isoWeekdayOf(jsDay), "short");
}

interface ScheduleStatus {
  window: string;
  days: string;
  status: "open" | "late" | "threshold" | "missed" | "skipped";
  label: string;
  minutesPastEnd: number | null;
}

interface MedicationResult {
  /** Whose medication it is shows; what it is does not. */
  id: string;
  user: string;
  timezone: string;
  localTime: string;
  dayOfWeek: string;
  notificationsEnabled: boolean;
  schedules: ScheduleStatus[];
  eventsToday: number;
}

/**
 * POST: where today's doses stand, for the admin panel. It only reads: the
 * worker sends the reminders, by each dose's own state, and a second sender
 * behind a button reached every account on the instance with this route's
 * coarser reading of the plan.
 *
 * The medications belong to other people, so the answer names each by its id
 * and its owner, never by its name or dose.
 *
 * Instance-wide without a body; an optional `userId` narrows it to one
 * account. Cookie sessions only, as every admin route.
 */
export const POST = apiHandler(async (request: NextRequest) => {
  await requireAdmin();
  const locale = await resolveServerLocale({ request });

  // A bodyless POST is the admin console's own call (`apiPost(path)` sends no
  // body and no content-type), so the parse only runs when a JSON body is
  // actually presented. An empty object is the same instance-wide check.
  let input: unknown = {};
  if (isJsonContentType(request.headers.get("content-type"))) {
    const { data, error } = await safeJson(request, { maxBytes: 4 * 1024 });
    if (error) return error;
    input = data ?? {};
  }
  const parsed = adminReminderCheckSchema.safeParse(input);
  if (!parsed.success) return returnAllZodIssues(parsed.error);
  const scopedUserId = parsed.data.userId ?? null;

  annotate({
    action: { name: "admin.notifications.reminder-check" },
    meta: { scope: scopedUserId ? "account" : "instance" },
  });

  const now = new Date();

  const appSettings = await prisma.appSettings.findUnique({
    where: { id: "singleton" },
    select: { reminderMissedMinutes: true },
  });
  const missedMinutes = appSettings?.reminderMissedMinutes ?? 240;

  const medications = await prisma.medication.findMany({
    where: {
      active: true,
      // What the worker reminds of: never a medication with intake tracking off.
      ...TRACKED_INTAKE_WHERE,
      // Absent selector ⇒ no `userId` key ⇒ the whole instance.
      ...(scopedUserId ? { userId: scopedUserId } : {}),
    },
    include: {
      schedules: { orderBy: MEDICATION_SCHEDULE_ORDER },
      user: { select: { id: true, username: true, timezone: true } },
    },
  });

  const results: MedicationResult[] = [];

  for (const med of medications) {
    const userTz = med.user.timezone || DEFAULT_TIMEZONE;
    const { start: todayStart, end: todayEnd } = getUserTodayBounds(
      now,
      userTz,
    );
    const currentTime = now.toLocaleTimeString("en-GB", {
      timeZone: userTz,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const todayDow = getDayOfWeekInTz(now, userTz);

    const eventCount = await prisma.medicationIntakeEvent.count({
      where: {
        medicationId: med.id,
        userId: med.user.id,
        scheduledFor: { gte: todayStart, lte: todayEnd },
      },
    });

    const scheduleStatuses: ScheduleStatus[] = [];

    const sortedSchedules = [...med.schedules].sort((a, b) =>
      a.windowStart.localeCompare(b.windowStart),
    );

    for (const schedule of sortedSchedules) {
      const recurrence = parseScheduleRecurrence(schedule.daysOfWeek);
      const endMins = parseTimeToMinutes(schedule.windowEnd);
      const currentMins = parseTimeToMinutes(currentTime);
      const minutesPastEnd = currentMins - endMins;

      const dayMatch =
        recurrence.daysOfWeek.length === 0 ||
        recurrence.daysOfWeek.includes(todayDow);

      const daysInfo =
        recurrence.daysOfWeek.length > 0
          ? recurrence.daysOfWeek.map((d) => dayLabel(locale, d)).join(", ")
          : "Täglich";

      let status: ScheduleStatus["status"];
      let label: string;

      if (!dayMatch) {
        status = "skipped";
        label = "Heute kein geplanter Tag";
      } else if (currentMins <= endMins) {
        status = "open";
        label = `Fenster noch offen (endet um ${schedule.windowEnd})`;
      } else if (minutesPastEnd <= missedMinutes) {
        status = "threshold";
        label = `Fenster vorbei seit ${minutesPastEnd} Min (Threshold: ${missedMinutes} Min)`;
      } else {
        status = "missed";
        label = `Missed-Threshold erreicht (${minutesPastEnd} Min > ${missedMinutes} Min)`;
      }

      scheduleStatuses.push({
        window: `${schedule.windowStart}–${schedule.windowEnd}`,
        days: daysInfo,
        status,
        label,
        minutesPastEnd:
          dayMatch && currentMins > endMins ? minutesPastEnd : null,
      });
    }

    results.push({
      id: med.id,
      user: med.user.username,
      timezone: userTz,
      localTime: currentTime,
      dayOfWeek: dayLabel(locale, todayDow),
      notificationsEnabled: med.notificationsEnabled,
      schedules: scheduleStatuses,
      eventsToday: eventCount,
    });
  }

  return apiSuccess({
    timestamp: now.toISOString(),
    missedThresholdMinutes: missedMinutes,
    scoped: scopedUserId !== null,
    medications: results,
    message: getServerTranslator(locale).t("admin.reminderCheckSuccess"),
  });
});
