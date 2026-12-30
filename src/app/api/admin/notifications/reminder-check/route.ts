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
import { spanLabel } from "@/lib/jobs/reminder-phases";
import { getUserTodayBounds, getDayOfWeekInTz } from "@/lib/tz/local-day";
import { openDoseStateAt } from "@/lib/medications/dose-state/resolve";
import {
  loadReminderSlots,
  reminderSlotKey,
} from "@/lib/medications/scheduling/reminder-slots";
import { loadRemindableMedications } from "@/lib/medications/scheduling/remindable-medications";
import { reminderSlotDose } from "@/lib/medications/rolling-takes";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import type { Locale } from "@/lib/i18n/config";
import { resolveServerLocale } from "@/lib/i18n/server-locale";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { isoWeekdayOf, weekdayName } from "@/lib/i18n/weekdays";

export const dynamic = "force-dynamic";

/** A `getDay()` value (0 = Sunday) as a short day name in the reader's language. */
function dayLabel(locale: Locale, jsDay: number): string {
  return weekdayName(locale, isoWeekdayOf(jsDay), "short");
}

interface ScheduleStatus {
  window: string;
  /** Weekdays or "every day"; empty for a plan with another rhythm. */
  days: string;
  status: "open" | "late" | "threshold" | "missed" | "skipped";
  label: string;
  minutesPastEnd: number | null;
}

/** What the panel colours a dose by; a dose taken or skipped needs nothing. */
const CHECK_STATUS = {
  pending: "open",
  due: "open",
  overdue: "threshold",
  missed: "missed",
  logged: "skipped",
} as const;

const STATE_LABEL_KEY = {
  pending: "medications.dose.state.pending",
  due: "medications.dose.state.due",
  overdue: "medications.dose.state.overdue",
  missed: "medications.dose.state.missed",
  logged: "nutrients.detail.logged",
} as const;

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
 * worker sends the reminders. Whether a dose is overdue or missed is the
 * dose's own state, read off the slots the worker reminds
 * (`reminder-slots.ts`); the "missed threshold" setting has no say in it.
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
  const { t } = getServerTranslator(locale);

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

  // The worker's own rows. No account named: the whole instance.
  const medications = await loadRemindableMedications(prisma, scopedUserId);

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
    const { remindable, answered } = await loadReminderSlots(
      prisma,
      med,
      userTz,
      now,
    );

    for (const schedule of med.schedules) {
      const recurrence = parseScheduleRecurrence(schedule.daysOfWeek);
      const daily =
        schedule.rollingIntervalDays === null &&
        /^(?:FREQ=DAILY(?:;INTERVAL=1)?)?$/.test(schedule.rrule ?? "");
      const days =
        recurrence.daysOfWeek.length > 0
          ? recurrence.daysOfWeek.map((d) => dayLabel(locale, d)).join(", ")
          : daily
            ? t("medications.scheduling.cadence.kind.daily")
            : "";
      // Today's doses, and an earlier one still open: a weekly dose stays
      // takeable for days.
      const doses = remindable.filter(
        (s) =>
          s.scheduleId === schedule.id &&
          s.owed &&
          (s.slotInstant >= todayStart || now <= s.missedAfter),
      );
      if (doses.length === 0) {
        scheduleStatuses.push({
          window: `${schedule.windowStart}–${schedule.windowEnd}`,
          days,
          status: "skipped",
          label: t("medications.detail.overview.today.noneToday"),
          minutesPastEnd: null,
        });
        continue;
      }

      for (const dose of doses) {
        const state = answered.has(reminderSlotKey(dose))
          ? "logged"
          : openDoseStateAt(dose, now);
        const minutesPastEnd = Math.floor(
          (now.getTime() - dose.overdueSince.getTime()) / 60_000,
        );
        const missed = state === "missed";
        const past = missed || state === "overdue";

        scheduleStatuses.push({
          window: dose.timeOfDay,
          days,
          status: CHECK_STATUS[state],
          label:
            state === "overdue"
              ? `${t(STATE_LABEL_KEY.overdue)}, ${spanLabel(minutesPastEnd, locale)}`
              : t(STATE_LABEL_KEY[state]),
          minutesPastEnd: past ? minutesPastEnd : null,
        });
      }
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
    message: t("admin.reminderCheckSuccess"),
  });
});
