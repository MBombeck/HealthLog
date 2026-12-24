import type { NextRequest } from "next/server";

import { prisma } from "@/lib/db";
import { apiHandler, requireAdmin } from "@/lib/api-handler";
import { annotate, getEvent } from "@/lib/logging/context";
import {
  apiSuccess,
  returnAllZodIssues,
  safeJson,
  isJsonContentType,
} from "@/lib/api-response";
import { adminReminderCheckSchema } from "@/lib/validations/notifications";
import { parseScheduleRecurrence } from "@/lib/medication-schedule";
import { sendDoseReminder } from "@/lib/notifications/dose-reminder";
import { spanLabel } from "@/lib/jobs/reminder-phases";
import { getUserTodayBounds, getDayOfWeekInTz } from "@/lib/tz/local-day";
import { sendsMedicationReminders } from "@/lib/medications/auto-mark-taken";
import { TRACKED_INTAKE_WHERE } from "@/lib/medications/intake-tracking";
import { openDoseStateAt } from "@/lib/medications/dose-state/resolve";
import {
  loadReminderSlots,
  reminderSlotKey,
} from "@/lib/medications/scheduling/reminder-slots";
import { LIVE_ERA_REVISION_ARGS } from "@/lib/medications/scheduling/live-era";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import type { Locale } from "@/lib/i18n/config";
import { resolveServerLocale } from "@/lib/i18n/server-locale";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { isoWeekdayOf, weekdayName } from "@/lib/i18n/weekdays";
import { MEDICATION_SCHEDULE_ORDER } from "@/lib/medications/read-order";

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
  notificationSent: boolean;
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
  name: string;
  dose: string;
  user: string;
  timezone: string;
  localTime: string;
  dayOfWeek: string;
  notificationsEnabled: boolean;
  schedules: ScheduleStatus[];
  eventsToday: number;
}

/**
 * POST: Execute the reminder check — analyses medications AND sends
 * notifications for overdue schedules (late + missed). Returns detailed
 * results for display in the admin panel. Whether a dose is overdue or missed
 * is the dose's own state, read off the slots the worker reminds
 * (`reminder-slots.ts`); the "missed threshold" setting has no say in it.
 *
 * ## Scope
 *
 * The sweep is instance-wide by default: no body, every active medication on
 * the instance, one dispatch per overdue slot. That is the operator button's
 * long-standing behaviour and it stays.
 *
 * An optional `userId` in the body narrows it to ONE account. The direction
 * that matters is easy to state backwards, so it is written here: the hazard a
 * caller of this route creates is not that somebody else writes into its
 * window, it is that THIS call dispatches into everybody else's — a run reaches
 * every account that has an overdue dose and a configured channel. A caller
 * that only means to sweep one account names it and stops being a second
 * writer for every other one.
 *
 * Naming an account cannot widen anything. `requireAdmin()` is cookie-only by
 * construction, so a Bearer token — wildcard scope included — never reaches
 * this handler at all, and the field only ever removes rows from the `where`.
 */
export const POST = apiHandler(async (request: NextRequest) => {
  await requireAdmin();
  const locale = await resolveServerLocale({ request });
  const { t } = getServerTranslator(locale);

  // A bodyless POST is the admin console's own call (`apiPost(path)` sends no
  // body and no content-type), so the parse only runs when a JSON body is
  // actually presented. An empty object is the same instance-wide sweep.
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
      // v1.39.1 (#1033) — the manual check reminds exactly what the worker
      // reminds: never a medication with intake tracking off.
      ...TRACKED_INTAKE_WHERE,
      // Absent selector ⇒ no `userId` key ⇒ the instance-wide sweep.
      ...(scopedUserId ? { userId: scopedUserId } : {}),
    },
    include: {
      schedules: { orderBy: MEDICATION_SCHEDULE_ORDER },
      scheduleRevisions: LIVE_ERA_REVISION_ARGS,
      user: {
        select: {
          id: true,
          username: true,
          timezone: true,
          locale: true,
          timeFormat: true,
          dateFormat: true,
        },
      },
    },
  });

  const results: MedicationResult[] = [];
  let notificationsSent = 0;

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
          (s.slotInstant >= todayStart || now <= s.missedAfter),
      );
      if (doses.length === 0) {
        scheduleStatuses.push({
          window: `${schedule.windowStart}–${schedule.windowEnd}`,
          days,
          status: "skipped",
          label: t("medications.detail.overview.today.noneToday"),
          minutesPastEnd: null,
          notificationSent: false,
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
        let notificationSent = false;

        // A medication whose doses are recorded automatically is never
        // reminded, here or in the worker.
        if (past && sendsMedicationReminders(med, { now, timeZone: userTz })) {
          try {
            await sendDoseReminder({
              medication: { ...med, dose: schedule.dose ?? med.dose },
              recipient: med.user,
              timeZone: userTz,
              slotInstant: dose.slotInstant,
              missed,
              minutesOverdue: minutesPastEnd,
            });
            notificationSent = true;
            notificationsSent++;
          } catch (err) {
            getEvent()?.addWarning(
              "Notification failed for " + med.name + ": " + err,
            );
          }
        }

        scheduleStatuses.push({
          window: dose.timeOfDay,
          days,
          status: CHECK_STATUS[state],
          label:
            state === "overdue"
              ? `${t(STATE_LABEL_KEY.overdue)}, ${spanLabel(minutesPastEnd, locale)}`
              : t(STATE_LABEL_KEY[state]),
          minutesPastEnd: past ? minutesPastEnd : null,
          notificationSent,
        });
      }
    }

    results.push({
      name: med.name,
      dose: med.dose,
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
    notificationsSent,
    message: t("admin.reminderCheckSuccess"),
  });
});
