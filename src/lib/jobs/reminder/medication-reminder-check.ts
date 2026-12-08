/**
 * Medication-reminder check: the 15-minute tick that finds due and overdue intakes, mints missed-dose rows, escalates phases, and dispatches notifications. Also prunes scheduled Telegram deletions.
 *
 * Extracted from reminder-worker.ts, which owns the queue names, cron
 * schedules, and boss.work registrations.
 */
import {
  nextSlotHeldBySnooze,
  SNOOZE_ANCHOR_INCLUDE,
  snoozeAnchor,
  snoozeHoldsSlot,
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
import { buildBandsForMedication } from "@/lib/medications/scheduling/band-minter";
import { attributeIntakeToSlot } from "@/lib/medications/scheduling/attribution";
import { nearestAnchorBand } from "@/lib/medications/scheduling/dose-history";
import { occurrencesBetween } from "@/lib/medications/scheduling/recurrence";
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
  resolveSlotPhaseWindow,
  shouldMintMissedDoseRow,
} from "@/lib/medications/scheduling/worker-helpers";
import {
  DEFAULT_PHASE_CONFIG,
  resolvePhaseThresholds,
  determinePhase,
  getPhaseMessage,
  getPhaseKeyboard,
  openingPhase,
} from "@/lib/jobs/reminder-phases";
import {
  claimNotificationEvent,
  medicationReminderDedupKey,
  REMINDER_DEDUP_LOOKBACK_MS,
} from "@/lib/notifications/reminder-dedup";
import { getUserTodayBounds as getUserTodayBoundsUtil } from "@/lib/tz/local-day";
import { getWorkerPrisma, parseTimeToMinutes } from "./shared";
import { cleanupScheduledTelegramDeletions } from "./telegram-deletion-cleanup";
import { TRACKED_INTAKE_WHERE } from "@/lib/medications/intake-tracking";
import { sendsMedicationReminders } from "@/lib/medications/auto-mark-taken";
import {
  LIVE_ERA_REVISION_ARGS,
  liveEraStart as liveEraStartOf,
  predatesMedication,
} from "@/lib/medications/scheduling/live-era";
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
import {
  determineStartPhase,
  getStartPhaseMessage,
  reminderPhaseAnchor,
} from "./reminder-start-phases";
import { maybeSendEveningDigest } from "@/lib/telegram-digest";

/** `YYYY-MM-DD` of an instant in the user's zone (local-day comparison). */
function localDayKey(at: Date, timeZone: string): string {
  return at.toLocaleDateString("sv-SE", { timeZone });
}

export interface ReminderCheckPayload {
  triggeredAt: string;
}

const getUserTodayBounds = getUserTodayBoundsUtil;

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

// The snooze scope is shared with the today list (`snooze-scope.ts`).
export { nextSlotHeldBySnooze, snoozeHoldsSlot };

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
        const { start: todayStart, end: todayEnd } = getUserTodayBounds(
          now,
          userTz,
        );
        // A dose window may cross local midnight. Look back far enough to
        // retain yesterday's canonical occurrence on 23/25-hour DST days;
        // candidate filtering below admits a prior-day slot only when its
        // own resolved window reaches into today.
        const reminderOccurrenceStart = new Date(
          todayStart.getTime() - 48 * 60 * 60 * 1000,
        );

        // v1.7.0 code-correctness M4 — fetch today's intake events so a
        // logged dose suppresses the reminder for the SLOT it belongs to,
        // not a positional running counter. The pre-v1.7 code suppressed
        // by `eventCount > schedulesProcessed`, which attributed a logged
        // morning dose to whichever slot iterated first; with an unsorted
        // `timesOfDay = ["20:00","08:00"]` that suppressed the evening
        // reminder while the morning still fired. We match by time-of-day
        // proximity instead. Worker-minted RED placeholders (takenAt null,
        // not skipped, source REMINDER) are NOT a user action, so they are
        // excluded from the suppression set.
        const todayEvents = await prisma.medicationIntakeEvent.findMany({
          where: {
            medicationId: med.id,
            userId: med.user.id,
            // v1.7.0 sync — a tombstoned dose is no longer a logged
            // action, so it must not suppress today's reminder.
            deletedAt: null,
            scheduledFor: {
              gte: reminderOccurrenceStart,
              lte: todayEnd,
            },
          },
          select: {
            scheduledFor: true,
            takenAt: true,
            skipped: true,
            attributionSource: true,
            updatedAt: true,
          },
        });
        // The worker reminds only the live schedule rows. The newest active
        // revision ended when that live era began, so actions performed
        // before its boundary belong to the archived cadence and cannot
        // suppress a slot minted from today's replacement schedule. Explicit
        // skips and USER_PIN decisions are mutations, whose Prisma @updatedAt
        // timestamp records the decision. Ordinary takes use their takenAt.
        const liveEraStart =
          liveEraStartOf(med.scheduleRevisions)?.getTime() ?? null;
        const liveEraEvents =
          liveEraStart === null
            ? todayEvents
            : todayEvents.filter((event) => {
                const actionAt =
                  event.skipped || event.attributionSource === "USER_PIN"
                    ? event.updatedAt
                    : event.takenAt;
                return actionAt !== null && actionAt.getTime() >= liveEraStart;
              });
        const anchoredActionSlotInstants = liveEraEvents.flatMap((event) => {
          if (event.skipped) return [event.scheduledFor];
          if (
            event.takenAt !== null &&
            event.attributionSource === "USER_PIN" &&
            event.scheduledFor.getTime() !== event.takenAt.getTime()
          ) {
            return [event.scheduledFor];
          }
          return [];
        });
        const takenDoseInstants = liveEraEvents.flatMap((event) =>
          event.takenAt !== null &&
          !event.skipped &&
          event.attributionSource !== "USER_PIN"
            ? [event.takenAt]
            : [],
        );

        const phaseConfig = med.phaseConfig ?? DEFAULT_PHASE_CONFIG;

        // Each anchored or attributed action can suppress only one schedule
        // row, including when separate rows emit at the same instant.
        const claimedAnchoredActionIndexes = new Set<number>();
        const claimedTakenDoseIndexes = new Set<number>();

        const sortedSchedules = [...med.schedules].sort((a, b) =>
          a.windowStart.localeCompare(b.windowStart),
        );

        // The latest `takenAt` for this medication, once per tick and only
        // when a schedule on it is rolling: the recurrence engine needs
        // `lastIntakeAt` for a rolling cadence, a calendar one ignores it.
        // Failures read as "never logged", so a flaky DB does not
        // suppress reminders.
        const hasRollingSchedule = med.schedules.some(
          (s) => s.rollingIntervalDays !== null,
        );
        let lastIntakeAt: Date | null = null;
        if (hasRollingSchedule) {
          const lastIntake = await prisma.medicationIntakeEvent.findFirst({
            where: {
              userId: med.user.id,
              medicationId: med.id,
              // v1.7.0 sync — a tombstoned intake no longer anchors the
              // rolling-interval next-due computation.
              deletedAt: null,
              takenAt: { not: null },
            },
            orderBy: [{ takenAt: "desc" }, { id: "desc" }],
            select: { takenAt: true },
          });
          lastIntakeAt = lastIntake?.takenAt ?? null;
        }

        const canonicalSchedules = sortedSchedules.map(buildCanonicalSchedule);
        const recurrenceCtx = buildRecurrenceContext({
          medication: med,
          userTz,
          lastIntakeAt,
        });
        const occurrencesByScheduleId = new Map(
          canonicalSchedules.map((canonicalSchedule) => [
            canonicalSchedule.id,
            occurrencesBetween(
              canonicalSchedule,
              reminderOccurrenceStart,
              todayEnd,
              recurrenceCtx,
            ),
          ]),
        );

        // Attribute every action against one medication-wide pool. Each
        // schedule still mints its own cadence-aware bands, preserving its
        // late-tail shape, while the attribution primitive resolves overlaps
        // by status and nearest anchor across all schedule rows.
        //
        // The retrospective rolling minter normally omits the still-open
        // forward occurrence. Seed each rolling mint with the recurrence
        // engine's actual open slot for this day. This keeps skipped rows,
        // whose action instant is scheduledFor, attributable without treating
        // a skip as the next cadence anchor.
        const pooledOwnedSlotBands = canonicalSchedules.flatMap(
          (canonicalSchedule) => {
            const rollingOpenSlots =
              canonicalSchedule.rollingIntervalDays === null
                ? []
                : occurrencesBetween(
                    canonicalSchedule,
                    reminderOccurrenceStart,
                    todayEnd,
                    recurrenceCtx,
                  ).map((occurrence) => occurrence.at);
            const bands = buildBandsForMedication({
              medication: med,
              schedule: canonicalSchedule,
              ctx: recurrenceCtx,
              userTz,
              range: { from: reminderOccurrenceStart, to: todayEnd },
              now,
              intakeInstants: rollingOpenSlots,
            }).bands;
            return bands
              .filter(
                (band) =>
                  liveEraStart === null || band.at.getTime() >= liveEraStart,
              )
              .map((band) => ({
                scheduleId: canonicalSchedule.id,
                band,
              }));
          },
        );
        const pooledSlotBands = pooledOwnedSlotBands.map((owned) => owned.band);
        const scheduleIdByBand = new Map(
          pooledOwnedSlotBands.map((owned) => [owned.band, owned.scheduleId]),
        );
        const attributedAnchoredActionSlots = anchoredActionSlotInstants.map(
          (instant) => {
            const band = nearestAnchorBand(instant, pooledSlotBands);
            const scheduleId = band ? scheduleIdByBand.get(band) : undefined;
            return band && scheduleId
              ? { scheduleId, slotInstant: band.at.getTime() }
              : null;
          },
        );
        const attributedTakenDoseSlots = takenDoseInstants.map((instant) => {
          const band = attributeIntakeToSlot(instant, pooledSlotBands)?.band;
          const scheduleId = band ? scheduleIdByBand.get(band) : undefined;
          return band && scheduleId
            ? { scheduleId, slotInstant: band.at.getTime() }
            : null;
        });

        // The slot a running snooze was set ahead of, if any (see
        // `nextSlotHeldBySnooze`), read over every slot of the medication.
        const snoozeRunning =
          med.snoozedUntil !== null &&
          now.getTime() < med.snoozedUntil.getTime();
        const heldNextWindowStart = snoozeRunning
          ? nextSlotHeldBySnooze(
              sortedSchedules.flatMap((schedule, index) => {
                const canonicalSchedule = canonicalSchedules[index];
                return (
                  occurrencesByScheduleId.get(canonicalSchedule.id) ?? []
                ).map((occurrence) =>
                  resolveSlotPhaseWindow(
                    schedule,
                    occurrence.timeOfDay,
                    canonicalSchedule.doseWindows ?? null,
                    occurrence.at,
                    userTz,
                  ),
                );
              }),
              snoozeAnchor(med),
            )
          : null;

        for (
          let scheduleIndex = 0;
          scheduleIndex < sortedSchedules.length;
          scheduleIndex++
        ) {
          const schedule = sortedSchedules[scheduleIndex];
          const canonicalSchedule = canonicalSchedules[scheduleIndex];
          const scheduleOccurrences =
            occurrencesByScheduleId.get(canonicalSchedule.id) ?? [];
          if (scheduleOccurrences.length === 0) continue;

          // Each `timesOfDay` entry is its own slot with its own phase bounds;
          // logged-dose suppression uses the dose bands of intake attribution.
          // A schedule without `timesOfDay` emits one slot at `windowStart`
          // with `timeOfDay = ""` (byte-stable against legacy rows).
          const nowMs = now.getTime();
          const rolling = canonicalSchedule.rollingIntervalDays !== null;

          const hasFirstClassTimes =
            schedule.timesOfDay && schedule.timesOfDay.length > 0;
          // v1.7.0 code-correctness M4 — iterate slots in chronological
          // order so phase/dedup/suppression decisions are deterministic
          // and a logged dose maps to the nearest slot, not whichever the
          // stored array order happened to surface first.
          const slotTimes = (
            hasFirstClassTimes
              ? [...schedule.timesOfDay]
              : [schedule.windowStart]
          ).sort((a, b) => parseTimeToMinutes(a) - parseTimeToMinutes(b));

          for (const slotTime of slotTimes) {
            // Dedup key time-of-day: "" for a legacy single-window
            // schedule (byte-stable against pre-v1.7 rows), else the
            // explicit HH:mm.
            const dedupTimeOfDay = hasFirstClassTimes ? slotTime : "";
            // Select the latest canonical occurrence whose own phase window
            // is active for this tick. A prior-day occurrence is eligible
            // only when its resolved window crosses today's local boundary;
            // ordinary stale yesterday slots must not become new reminders.
            const phaseCandidate = scheduleOccurrences
              .filter((occurrence) => occurrence.timeOfDay === slotTime)
              .map((occurrence) => {
                const phaseWindow = resolveSlotPhaseWindow(
                  schedule,
                  slotTime,
                  canonicalSchedule.doseWindows ?? null,
                  occurrence.at,
                  userTz,
                );
                if (
                  occurrence.at.getTime() < todayStart.getTime() &&
                  phaseWindow.end.getTime() < todayStart.getTime()
                ) {
                  return null;
                }
                const minutesFromStart =
                  (nowMs - phaseWindow.start.getTime()) / 60_000;
                const minutesToEnd =
                  (phaseWindow.end.getTime() - nowMs) / 60_000;
                const windowDuration =
                  (phaseWindow.end.getTime() - phaseWindow.start.getTime()) /
                  60_000;
                const thresholds = resolvePhaseThresholds(
                  phaseConfig,
                  windowDuration,
                );
                // Local fork — REMINDER_PHASE_ANCHOR. Upstream anchors the
                // phases to the span END (a 22:00–23:59 dose reminded at
                // 22:59); "start" anchors them to the dose time itself.
                const startAnchored = reminderPhaseAnchor() === "start";
                const elapsedMinutes = minutesFromStart;
                const currentPhase = startAnchored
                  ? determineStartPhase(elapsedMinutes)
                  : determinePhase(
                      minutesToEnd,
                      minutesFromStart,
                      thresholds,
                    );
                return currentPhase
                  ? {
                      slotScheduledFor: occurrence.at,
                      windowStart: phaseWindow.start,
                      minutesToEnd,
                      elapsedMinutes,
                      currentPhase,
                      followUp: startAnchored
                        ? currentPhase !== "GREEN"
                        : currentPhase !==
                          openingPhase(thresholds, windowDuration),
                    }
                  : null;
              })
              .filter((candidate) => candidate !== null)
              .sort(
                (a, b) =>
                  b.slotScheduledFor.getTime() - a.slotScheduledFor.getTime(),
              )[0];
            if (!phaseCandidate) {
              console.warn(
                `REMINDER_DEBUG no-phase med=${med.name} slot=${slotTime} now=${now.toISOString()}`,
              );
              continue;
            }

            const {
              slotScheduledFor,
              windowStart,
              minutesToEnd,
              elapsedMinutes,
              currentPhase,
              followUp,
            } = phaseCandidate;
            console.warn(
              `REMINDER_DEBUG phase med=${med.name} slot=${slotTime} phase=${currentPhase} elapsed=${Math.round(elapsedMinutes)} scheduledFor=${slotScheduledFor.toISOString()}`,
            );
            const slotInstant = slotScheduledFor.getTime();
            // Not owed: before the live era, or before the medication existed.
            const early = predatesMedication(slotScheduledFor, med, rolling);
            if (
              early ||
              (liveEraStart !== null && slotInstant < liveEraStart)
            ) {
              continue;
            }

            // Skips and retained USER_PIN takes bind to the nearest canonical
            // anchor inside the dose-history epsilon. A released pin has
            // scheduledFor === takenAt and is deliberately ad-hoc, so it was
            // excluded above.
            let anchoredActionIdx = -1;
            for (let ai = 0; ai < attributedAnchoredActionSlots.length; ai++) {
              if (claimedAnchoredActionIndexes.has(ai)) continue;
              const attributed = attributedAnchoredActionSlots[ai];
              if (
                attributed?.scheduleId !== canonicalSchedule.id ||
                attributed.slotInstant !== slotInstant
              ) {
                continue;
              }
              anchoredActionIdx = ai;
              break;
            }
            if (anchoredActionIdx >= 0) {
              claimedAnchoredActionIndexes.add(anchoredActionIdx);
              console.warn(
                `REMINDER_DEBUG skip-anchored med=${med.name} slot=${slotTime}`,
              );
              continue;
            }

            // Taken actions do not necessarily land exactly on their slot, so
            // they use medication-wide pooled band attribution.
            let matchedIdx = -1;
            let matchedDist = Infinity;
            for (let li = 0; li < takenDoseInstants.length; li++) {
              if (claimedTakenDoseIndexes.has(li)) continue;
              const attributed = attributedTakenDoseSlots[li];
              if (
                attributed?.scheduleId !== canonicalSchedule.id ||
                attributed.slotInstant !== slotInstant
              ) {
                continue;
              }
              const distance = Math.abs(
                takenDoseInstants[li].getTime() - slotInstant,
              );
              if (distance < matchedDist) {
                matchedDist = distance;
                matchedIdx = li;
              }
            }
            // Local fork — a take only suppresses the reminder of a slot on
            // ITS OWN local day. Upstream pooled the bands of the whole
            // lookback window, so yesterday's 22:00 take matched today's
            // 22:00 band and silenced the evening reminder for a dose nobody
            // had taken yet (the "Метформин never reminded" case).
            if (matchedIdx >= 0) {
              const takenInstant = takenDoseInstants[matchedIdx];
              const sameLocalDay =
                localDayKey(takenInstant, userTz) ===
                localDayKey(slotScheduledFor, userTz);
              console.warn(
                `REMINDER_DEBUG skip-taken med=${med.name} slot=${slotTime} takenAt=${takenInstant.toISOString()} sameDay=${sameLocalDay}`,
              );
              if (sameLocalDay) {
                claimedTakenDoseIndexes.add(matchedIdx);
                continue;
              }
              matchedIdx = -1;
              matchedDist = Infinity;
            }

            // A snooze answers the reminder of the slot that was open when it
            // was set, so it holds only slots whose window had opened by then,
            // or, set while none was open, the next slot to open.
            // `snoozedUntil` lives on the medication row; the instant the
            // snooze was set lives in its own row, which no other write to
            // the medication moves (`snooze-scope.ts`). A later slot of
            // the same medication, such as the evening dose after a morning
            // "skip" that snoozes to the end of the day, is still reminded.
            if (
              snoozeHoldsSlot(
                med.snoozedUntil,
                snoozeAnchor(med),
                windowStart,
                now,
                heldNextWindowStart,
              )
            ) {
              console.warn(
                `REMINDER_DEBUG skip-snooze med=${med.name} slot=${slotTime}`,
              );
              continue;
            }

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
            });

            if (sendsMedicationReminders(med, { now, timeZone: userTz })) {
              const claimed = await claimNotificationEvent(prisma, {
                recordUserId: med.user.id,
                eventType: "MEDICATION_REMINDER",
                dedupKey: dedupReason,
                since: new Date(now.getTime() - REMINDER_DEDUP_LOOKBACK_MS),
              });
              console.warn(
                `REMINDER_DEBUG claim med=${med.name} key=${dedupReason} claimed=${claimed}`,
              );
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
              // Local fork — the start-anchored ladder has its own copy
              // ("пора принять", "ещё не отмечено", …) instead of the
              // upstream "окно закроется через N мин" wording.
              const startAnchoredCopy = reminderPhaseAnchor() === "start";
              const phaseCopy = (locale: Locale) =>
                startAnchoredCopy
                  ? getStartPhaseMessage(
                      currentPhase,
                      med.name,
                      doseInfo,
                      timeWindow(locale),
                      elapsedMinutes,
                      locale,
                    )
                  : getPhaseMessage(
                      currentPhase,
                      med.name,
                      doseInfo,
                      timeWindow(locale),
                      Math.ceil(minutesToEnd),
                      locale,
                    );
              const { title, message } = phaseCopy(recipientLocale);
              const renderForRecipient = (locale: Locale) =>
                phaseCopy(locale);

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

      // Local fork — the 23:00 "всё принято" digest. Lives inside this tick
      // because it already runs every 15 minutes and already cleans up the
      // scheduled Telegram deletions; a second scheduler would only add a
      // window in which the two disagree.
      await maybeSendEveningDigest(now);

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
