/**
 * Medication-reminder check: the 15-minute tick that finds due and overdue intakes, mints missed-dose rows, escalates phases, and dispatches notifications. Also prunes scheduled Telegram deletions.
 *
 * Extracted from reminder-worker.ts, which owns the queue names, cron
 * schedules, and boss.work registrations.
 */
import { shownDeliveryForm } from "@/lib/medications/delivery-form";
import { OWNED_BY_ACTIVE_ACCOUNT } from "@/lib/account-deletion/active-account";
import { type Job } from "pg-boss";
import type { Locale } from "@/lib/i18n/config";
import { resolveJobLocale } from "@/lib/i18n/job-locale";
import { recordError, recordReminderCheck } from "@/lib/jobs/worker-status";
import { jobDone, type JobOutcome } from "@/lib/jobs/job-outcome";
import { withBackgroundEvent } from "@/lib/logging/background";
import { wentUndelivered } from "@/lib/notifications/delivery-outcome";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import { medicationDoseTag } from "@/lib/notifications/dose-tag";
import { planFactOf } from "@/lib/medications/scheduling/plan-line";
import {
  DAY_MS,
  loadReminderSlots,
  REMINDER_LOOKBACK_MS,
  reminderSlotKey,
  type ReminderSlot,
} from "@/lib/medications/scheduling/reminder-slots";
import { takeBeforeMove } from "@/lib/medications/scheduling/take-before-move";
import { loadRemindableMedications } from "@/lib/medications/scheduling/remindable-medications";
import { reminderSlotDose } from "@/lib/medications/rolling-takes";
import { shouldMintMissedDoseRow } from "@/lib/medications/scheduling/worker-helpers";
import { DEFAULT_PHASE_CONFIG } from "@/lib/medications/reminder-phase-config";
import {
  getPhaseKeyboard,
  getPhaseMessage,
  reminderPhaseAt,
  slotClock,
} from "@/lib/jobs/reminder-phases";
import {
  claimNotificationEvent,
  medicationReminderDedupKey,
} from "@/lib/notifications/reminder-dedup";
import { getWorkerPrisma, parseTimeToMinutes } from "./shared";
import { cleanupScheduledTelegramDeletions } from "./telegram-deletion-cleanup";
import { sendsMedicationReminders } from "@/lib/medications/auto-mark-taken";
import { namedDoseOf } from "@/lib/telegram-dose-button";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { resolveSnoozeMinutes } from "@/lib/validations/notification-prefs";

export interface ReminderCheckPayload {
  triggeredAt: string;
}

/** No reminder for a dose answered, held by another, or taken before a move. */
async function isSettled(
  med: { id: string; userId: string },
  slot: ReminderSlot,
  answered: ReadonlySet<string>,
  held: ReadonlySet<number>,
): Promise<boolean> {
  if (
    !slot.owed ||
    answered.has(reminderSlotKey(slot)) ||
    held.has(slot.slotInstant.getTime())
  ) {
    return true;
  }
  // Reads no intake unless the person changed time zones lately.
  const taken = await takeBeforeMove({
    userId: med.userId,
    medicationId: med.id,
    slot: slot.slotInstant,
    orSkipped: true,
  });
  return taken !== null;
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

      const medications = await loadRemindableMedications(prisma);

      // The per-slot facts the tick already emits as wide-event meta, counted
      // so the run's outcome carries them as scalars.
      let missedDosesMinted = 0;
      let notificationsDispatched = 0;
      let notificationsFailed = 0;

      for (const med of medications) {
        const userTz = med.user.timezone || DEFAULT_TIMEZONE;
        const { remindable, answered, held, putOff, snoozedAt } =
          await loadReminderSlots(prisma, med, userTz, now);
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
                const reminder = reminderPhaseAt(
                  slot,
                  phaseConfig,
                  now,
                  putOff.has(slot.slotInstant.getTime()) ? snoozedAt : null,
                );
                return reminder ? [{ slot, ...reminder }] : [];
              })
              .at(-1);
            if (!due) continue;
            const { slot, phase: currentPhase, followUp, again } = due;
            const slotScheduledFor = slot.slotInstant;
            if (await isSettled(med, slot, answered, held)) continue;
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
              localDate: (slot.repeatAt ?? slotScheduledFor).toLocaleDateString(
                "sv-SE",
                { timeZone: userTz },
              ),
              snoozedAt: again ? snoozedAt : null,
              repeats: slot.repeatAt ? slot.slotInstant : null,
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

            const slotDose = await reminderSlotDose(prisma, med, userTz, slot);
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
                    ...planFactOf(slotScheduledFor),
                  },
                });

                missedDosesMinted++;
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
              const renderForRecipient = (locale: Locale) =>
                getPhaseMessage(
                  currentPhase,
                  med.name,
                  slotDose,
                  timeWindow(locale),
                  Math.ceil(minutesToOverdue),
                  locale,
                );
              const { title, message } = renderForRecipient(recipientLocale);

              const keyboard = getPhaseKeyboard(
                currentPhase,
                med.id,
                recipientLocale,
                resolveSnoozeMinutes(med.user.notificationPrefs),
                shownDeliveryForm(med),
                namedDoseOf(slotScheduledFor, userTz),
              );

              // The slot as ISO 8601: the iOS snooze pins to it.
              const scheduledAtIso = slotScheduledFor.toISOString();

              const outcome = await dispatchNotification({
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
                  // Stable per-slot tag: a re-fired reminder for the same slot
                  // replaces the one on the lock screen instead of stacking. Web
                  // Push takes nothing back once the dose is logged; only the
                  // iPhone withdraws its reminder. A tap opens the card in
                  // the list, where the open dose offers Take and Skip.
                  webPushTag: medicationDoseTag(med.id, scheduledAtIso),
                  url: `/medications?highlight=${encodeURIComponent(med.id)}`,
                },
              });
              // The dispatcher never throws. The claim stays stamped on a
              // failure, by design (`reminder-dedup.ts`), so the count is the
              // only trace that this slot's notice never left the host.
              if (outcome.dispatched) notificationsDispatched++;
              else if (wentUndelivered(outcome)) notificationsFailed++;
            }
          }
        }
      }

      // Clean up expired snoozes, once this tick has brought their doses back:
      // `loadReminderSlots` reads the end of a snooze off the column.
      await prisma.medication.updateMany({
        where: { snoozedUntil: { lte: now }, ...OWNED_BY_ACTIVE_ACCOUNT },
        data: { snoozedUntil: null },
      });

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
