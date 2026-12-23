/**
 * Medication-reminder check: the 15-minute tick that finds due and overdue intakes, mints missed-dose rows, escalates phases, and dispatches notifications. Also prunes scheduled Telegram deletions.
 *
 * Extracted from reminder-worker.ts, which owns the queue names, cron
 * schedules, and boss.work registrations.
 */
import {
  doseAnsweredBySnooze,
  SNOOZE_ANCHOR_INCLUDE,
  slotsHeldBySnooze,
  snoozeAnchor,
} from "@/lib/medications/snooze-scope";
import { OWNED_BY_ACTIVE_ACCOUNT } from "@/lib/account-deletion/active-account";
import { type Job } from "pg-boss";
import type { Locale } from "@/lib/i18n/config";
import { resolveJobLocale } from "@/lib/i18n/job-locale";
import { recordError, recordReminderCheck } from "@/lib/jobs/worker-status";
import { jobDone, type JobOutcome } from "@/lib/jobs/job-outcome";
import { withBackgroundEvent } from "@/lib/logging/background";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import { medicationDoseTag } from "@/lib/notifications/dose-tag";
import {
  DAY_MS,
  loadReminderSlots,
  REMINDER_LOOKBACK_MS,
  reminderSlotKey,
} from "@/lib/medications/scheduling/reminder-slots";
import { shouldMintMissedDoseRow } from "@/lib/medications/scheduling/worker-helpers";
import { DEFAULT_PHASE_CONFIG } from "@/lib/medications/reminder-phase-config";
import {
  getPhaseKeyboard,
  getPhaseMessage,
  reminderPhaseAt,
} from "@/lib/jobs/reminder-phases";
import {
  claimNotificationEvent,
  medicationReminderDedupKey,
} from "@/lib/notifications/reminder-dedup";
import { getWorkerPrisma, parseTimeToMinutes } from "./shared";
import { cleanupScheduledTelegramDeletions } from "./telegram-deletion-cleanup";
import { TRACKED_INTAKE_WHERE } from "@/lib/medications/intake-tracking";
import { sendsMedicationReminders } from "@/lib/medications/auto-mark-taken";
import { LIVE_ERA_REVISION_ARGS } from "@/lib/medications/scheduling/live-era";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { MEDICATION_SCHEDULE_ORDER } from "@/lib/medications/read-order";
import { resolveSnoozeMinutes } from "@/lib/validations/notification-prefs";
import { isModuleEnabled } from "@/lib/modules/gate";
import { getEvent } from "@/lib/logging/context";
import {
  makeFormatters,
  type DateFormatPreference,
  type TimeFormatPreference,
} from "@/lib/format-locale";

export interface ReminderCheckPayload {
  triggeredAt: string;
}

/**
 * Every medication the tick may remind about, with its schedules, phase
 * config, live-era revisions and the owner's timezone and locale.
 *
 * Active only. As-needed (PRN) medications never remind: they carry zero
 * schedules anyway (the per-schedule loop would be a no-op), but the explicit
 * predicate keeps them out of the tick's per-medication intake reads
 * entirely. A medication with intake tracking off keeps its schedule rows as
 * a record, so it is excluded explicitly: no reminder on any channel and no
 * missed-dose placeholder (#1033). And none whose account is pending
 * deletion: that record is frozen until it is erased or given back.
 *
 * Nor any of a person who switched the Medications module off: no reminder
 * and no missed-dose placeholder while it is off, as the mood reminder does
 * for the Mood module. One module read per owner per tick.
 */
async function loadRemindableMedications(
  prisma: ReturnType<typeof getWorkerPrisma>,
) {
  const medications = await prisma.medication.findMany({
    where: {
      active: true,
      asNeeded: false,
      ...TRACKED_INTAKE_WHERE,
      ...OWNED_BY_ACTIVE_ACCOUNT,
    },
    include: {
      schedules: { orderBy: MEDICATION_SCHEDULE_ORDER },
      phaseConfig: true,
      scheduleRevisions: LIVE_ERA_REVISION_ARGS,
      ...SNOOZE_ANCHOR_INCLUDE,
      user: {
        select: {
          id: true,
          timezone: true,
          // Used to localise the reminder title / message / keyboard
          // labels per user. Null falls back to the app default.
          locale: true,
          // How the slot time is spelled (`slotClock`).
          timeFormat: true,
          dateFormat: true,
          // The snooze length the Telegram "Remind me later" button offers.
          notificationPrefs: true,
        },
      },
    },
  });
  const moduleOff = new Set<string>();
  for (const userId of new Set(medications.map((med) => med.user.id))) {
    if (!(await isModuleEnabled(userId, "medications"))) moduleOff.add(userId);
  }
  if (moduleOff.size > 0) {
    getEvent()?.addMeta(
      "medication_reminder.skipped_module_disabled",
      moduleOff.size,
    );
  }
  return medications.filter((med) => !moduleOff.has(med.user.id));
}

/**
 * The slot's clock time as the person reads it everywhere else in the app:
 * their hour cycle, through the same formatter as the medication card. AUTO
 * follows the message's language, so an `en` reminder reads "08:00 PM" where
 * a `de` one reads "20:00". The slot's instant is formatted in the person's
 * zone; the bare `HH:mm` would be read in the server's.
 */
export function slotClock(
  slot: Date,
  timeZone: string,
  person: {
    timeFormat: TimeFormatPreference;
    dateFormat: DateFormatPreference;
  },
): (locale: Locale) => string {
  return (locale) =>
    makeFormatters(locale, timeZone, person.timeFormat, person.dateFormat).time(
      slot,
    );
}

/**
 * Check all active medications for each user and determine reminder phases.
 * Uses phase-based logic (GREEN/YELLOW/ORANGE/RED) to send one notification
 * per phase transition rather than every 15 minutes.
 */
export async function handleReminderCheck(
  jobs: Job<ReminderCheckPayload>[],
): Promise<JobOutcome> {
  void jobs;
  return withBackgroundEvent("job.medication_reminder", async (evt) => {
    const prisma = getWorkerPrisma();
    try {
      recordReminderCheck();
      const now = new Date();

      // Clean up expired scheduled Telegram message deletions
      await cleanupScheduledTelegramDeletions();

      // Clean up expired snoozes
      await prisma.medication.updateMany({
        where: { snoozedUntil: { lt: now }, ...OWNED_BY_ACTIVE_ACCOUNT },
        data: { snoozedUntil: null },
      });

      const medications = await loadRemindableMedications(prisma);

      // The per-slot facts the tick already emits as wide-event meta, counted
      // so the run's outcome carries them as scalars.
      let missedDosesMinted = 0;
      let notificationsDispatched = 0;
      let notificationsFailed = 0;

      for (const med of medications) {
        const userTz = med.user.timezone || DEFAULT_TIMEZONE;
        const { slots, remindable, answered } = await loadReminderSlots(
          prisma,
          med,
          userTz,
          now,
        );
        // The doses a snooze can hold, by the today list's own rule.
        const open = slots.filter((s) => !answered.has(reminderSlotKey(s)));
        const held = slotsHeldBySnooze({
          snoozedUntil: med.snoozedUntil,
          snoozedAt: snoozeAnchor(med),
          doses: open,
          now,
        });
        // The dose the last snooze put off. Only its own record dates it: the
        // medication's `updatedAt` moves with every write to the row and
        // would bring the reminder back for no reason.
        const snoozedAt = med.snooze?.snoozedAt ?? null;
        const putOff = snoozedAt && doseAnsweredBySnooze(open, snoozedAt);

        const phaseConfig = med.phaseConfig ?? DEFAULT_PHASE_CONFIG;
        const sortedSchedules = [...med.schedules].sort((a, b) =>
          a.windowStart.localeCompare(b.windowStart),
        );

        for (const schedule of sortedSchedules) {
          const hasFirstClassTimes = schedule.timesOfDay.length > 0;
          // Slots in chronological order, so phase and dedup decisions do not
          // depend on the order the times were stored in.
          const slotTimes = (
            hasFirstClassTimes
              ? [...schedule.timesOfDay]
              : [schedule.windowStart]
          ).sort((a, b) => parseTimeToMinutes(a) - parseTimeToMinutes(b));

          for (const slotTime of slotTimes) {
            // "" for a legacy single-window schedule, which the Telegram
            // message ledger keys that way.
            const dedupTimeOfDay = hasFirstClassTimes ? slotTime : "";
            // The latest dose at this time of day that has a reminder due.
            const due = remindable
              .filter(
                (s) => s.scheduleId === schedule.id && s.timeOfDay === slotTime,
              )
              .flatMap((slot) => {
                const snoozed =
                  putOff?.open === true &&
                  putOff.slotInstant.getTime() === slot.slotInstant.getTime();
                const reminder = reminderPhaseAt(
                  slot,
                  phaseConfig,
                  now,
                  snoozed,
                );
                return reminder ? [{ slot, snoozed, ...reminder }] : [];
              })
              .at(-1);
            if (!due) continue;
            const { slot, phase: currentPhase, followUp, snoozed } = due;
            const slotScheduledFor = slot.slotInstant;
            if (
              !slot.owed ||
              answered.has(reminderSlotKey(slot)) ||
              held.has(slotScheduledFor.getTime())
            ) {
              continue;
            }
            const minutesToOverdue =
              (slot.overdueSince.getTime() - now.getTime()) / 60_000;

            // Claim this slot/phase/local-day record event before mutable RED
            // handling or provider egress. The short locked transaction keeps
            // concurrent reminder ticks from both minting and delivering it.
            const dedupReason = medicationReminderDedupKey({
              medicationId: med.id,
              scheduleId: schedule.id,
              slotTime,
              phase: currentPhase,
              localDate: slotScheduledFor.toLocaleDateString("sv-SE", {
                timeZone: userTz,
              }),
              snoozedAt: snoozed ? snoozedAt : null,
            });

            if (sendsMedicationReminders(med, { now, timeZone: userTz })) {
              const claimed = await claimNotificationEvent(prisma, {
                recordUserId: med.user.id,
                eventType: "MEDICATION_REMINDER",
                dedupKey: dedupReason,
                // As far back as a slot can still be reminded: a weekly dose
                // stays overdue for days and is told so once.
                since: new Date(now.getTime() - REMINDER_LOOKBACK_MS - DAY_MS),
              });
              if (!claimed) continue;
            }

            const doseInfo = schedule.dose ?? med.dose;
            const timeWindow = slotClock(slotScheduledFor, userTz, med.user);

            // RED phase: create missed intake event for this slot.
            if (currentPhase === "RED") {
              // v1.8.2 — gate the missed-dose mint through the shared
              // guard. It refuses to mint when the slot already carries an
              // existing pending REMINDER row (P2002-collision avoidance,
              // tombstones included) OR an ACTIONED row (taken / skipped)
              // from ANY source. The intake write paths snap a "Genommen" /
              // "Übersprungen" write onto the canonical slot instant
              // (source-agnostic update), so a user who acted before the
              // RED phase opens has a live taken/skipped row at this exact
              // slot — minting here would re-create the duplicate the
              // write paths just collapsed.
              const shouldMint = await shouldMintMissedDoseRow(prisma, {
                userId: med.user.id,
                medicationId: med.id,
                scheduledFor: slotScheduledFor,
              });

              if (shouldMint) {
                await prisma.medicationIntakeEvent.create({
                  data: {
                    userId: med.user.id,
                    medicationId: med.id,
                    scheduledFor: slotScheduledFor,
                    takenAt: null,
                    skipped: false,
                    source: "REMINDER",
                  },
                });

                missedDosesMinted++;
                evt.addMeta("missed_dose", `${med.name}:${slotTime}`);
              }
            }

            // Send notification if enabled.
            //
            // `medication.clientManaged` is NOT consulted here. It suppresses
            // the server's APNs send only — the iOS client owns the local
            // banner, every other channel the user configured still delivers
            // — so the gate lives in the dispatcher's APNs branch, which is
            // the only place that knows whether an APNs send was on the table.
            if (sendsMedicationReminders(med, { now, timeZone: userTz })) {
              const recipientLocale = await resolveJobLocale(med.user.locale);
              const { title, message } = getPhaseMessage(
                currentPhase,
                med.name,
                doseInfo,
                timeWindow(recipientLocale),
                Math.ceil(minutesToOverdue),
                recipientLocale,
              );
              const renderForRecipient = (locale: Locale) =>
                getPhaseMessage(
                  currentPhase,
                  med.name,
                  doseInfo,
                  timeWindow(locale),
                  Math.ceil(minutesToOverdue),
                  locale,
                );

              const keyboard = getPhaseKeyboard(
                currentPhase,
                med.id,
                recipientLocale,
                resolveSnoozeMinutes(med.user.notificationPrefs),
              );

              // The slot as ISO 8601: the iOS snooze pins to it.
              const scheduledAtIso = slotScheduledFor.toISOString();

              evt.addMeta(
                "notification_phase",
                `${currentPhase}:${med.name}:${slotTime}`,
              );

              try {
                await dispatchNotification({
                  eventType: "MEDICATION_REMINDER",
                  userId: med.user.id,
                  title,
                  message,
                  renderForRecipient,
                  metadata: {
                    medicationId: med.id,
                    scheduleId: schedule.id,
                    phase: currentPhase,
                    // False for the reminder that announces the dose (the
                    // slot's opening phase), true for every escalation after
                    // it. A client that reminds locally at dose time
                    // (`medication.clientManaged`) replaces only the first
                    // one, so only that one is kept off APNs.
                    followUp,
                    date: slotScheduledFor.toLocaleDateString("sv-SE", {
                      timeZone: userTz,
                    }),
                    // v1.7.0 — carry the dedup time-of-day so
                    // the Telegram-message ledger keys per slot.
                    timeOfDay: dedupTimeOfDay,
                    scheduledAt: scheduledAtIso,
                    replyMarkup: keyboard,
                    // v1.18.4 — stable per-slot Web Push tag. The
                    // clear-on-taken push reuses the SAME tag so the SW
                    // replaces/closes this reminder when the dose is logged
                    // (the PWA equivalent of ending a Live Activity), and a
                    // re-fired reminder for the same slot coalesces instead
                    // of stacking on the lock screen. A tap opens the card in
                    // the list, where the open dose offers Take and Skip.
                    webPushTag: medicationDoseTag(med.id, scheduledAtIso),
                    url: `/medications?highlight=${encodeURIComponent(med.id)}`,
                  },
                });
                notificationsDispatched++;
              } catch (notifErr) {
                // One user's channel failing must not fail the tick — the
                // dedup anchor is already stamped, so the count is the only
                // trace this slot's notice never left the host.
                notificationsFailed++;
                evt.addWarning(
                  `Notification dispatch failed for ${currentPhase} phase ${med.name}: ${notifErr}`,
                );
              }
            }
          }
        }
      }

      return jobDone({
        medications: medications.length,
        missed_doses_minted: missedDosesMinted,
        notifications_dispatched: notificationsDispatched,
        notifications_failed: notificationsFailed,
      });
    } catch (err) {
      evt.setError(err);
      recordError();
      throw err;
    }
  });
}
