/**
 * Reminder phase resolution logic.
 * Determines which reminder a dose is due, from the dose's resolved state
 * and the person's reminder timing.
 */

import {
  openDoseStateAt,
  type DoseState,
} from "@/lib/medications/dose-state/resolve";
import type { ReminderSlot } from "@/lib/medications/scheduling/reminder-slots";
import type {
  PhaseConfig,
  PhaseMode,
} from "@/lib/medications/reminder-phase-config";
import { coerceLocale, type Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { resolveIntlLocale } from "@/lib/format-locale";
import { getNumberFormat } from "@/lib/intl/formatter-cache";
import { DEFAULT_SNOOZE_MINUTES } from "@/lib/medications/snooze-length";

export type ReminderPhase = "GREEN" | "YELLOW" | "ORANGE" | "RED";
/**
 * Convert a phase value to absolute minutes using the window duration.
 */
function resolveMinutes(
  value: number,
  mode: PhaseMode,
  windowDurationMin: number,
): number {
  if (mode === "PERCENT") {
    return Math.round((value / 100) * windowDurationMin);
  }
  return value;
}

/**
 * Resolve all phase thresholds to absolute minutes.
 * "Before" phases (green, yellow): minutes before window end.
 * "After" phases (orange, red): minutes after window end.
 */
export function resolvePhaseThresholds(
  config: PhaseConfig,
  windowDurationMin: number,
): {
  greenMinBefore: number;
  yellowMinBefore: number;
  orangeMinAfter: number;
  redMinAfter: number;
} {
  return {
    greenMinBefore: resolveMinutes(
      config.greenValue,
      config.greenMode,
      windowDurationMin,
    ),
    yellowMinBefore: resolveMinutes(
      config.yellowValue,
      config.yellowMode,
      windowDurationMin,
    ),
    orangeMinAfter: resolveMinutes(
      config.orangeValue,
      config.orangeMode,
      windowDurationMin,
    ),
    redMinAfter: resolveMinutes(
      config.redValue,
      config.redMode,
      windowDurationMin,
    ),
  };
}

/**
 * The first phase a slot's window reaches, which is the reminder that
 * announces the dose; every later phase is a follow-up for a dose that is
 * still open.
 *
 * It is not always GREEN. GREEN needs the window to have opened AND to be
 * within `greenMinBefore` of its end, while YELLOW needs only the second
 * condition with the smaller `yellowMinBefore`. A window no longer than the
 * YELLOW lead (a point slot such as 07:00 to 07:00 is zero minutes long)
 * reaches YELLOW first and never shows GREEN, and so does any configuration
 * whose GREEN lead is not longer than its YELLOW lead.
 */
export function openingPhase(
  thresholds: ReturnType<typeof resolvePhaseThresholds>,
  windowDurationMin: number,
): ReminderPhase {
  if (
    windowDurationMin <= thresholds.yellowMinBefore ||
    thresholds.greenMinBefore <= thresholds.yellowMinBefore
  ) {
    return "YELLOW";
  }
  return "GREEN";
}

/**
 * The reminder that announces a dose still inside its on-time window: GREEN
 * from the lead before the window's end, YELLOW from the shorter one, and
 * YELLOW again once the reminders have counted down while the dose is due
 * for hours or days yet.
 *
 * @param minutesToEnd - Minutes until `announceUntil`, negative after it
 * @param minutesFromStart - Minutes since `announceFrom`, negative before it
 */
function announcingPhase(
  minutesToEnd: number,
  minutesFromStart: number,
  thresholds: ReturnType<typeof resolvePhaseThresholds>,
): "GREEN" | "YELLOW" | null {
  if (minutesToEnd <= thresholds.yellowMinBefore) return "YELLOW";
  if (
    minutesToEnd <= thresholds.greenMinBefore &&
    minutesFromStart >= 0 // Don't fire green before window start
  ) {
    return "GREEN";
  }
  return null; // Not in any phase yet
}

/** The instants of a slot the phase is read from. */
export type ReminderPhaseSlot = Pick<
  ReminderSlot,
  | "dueAt"
  | "overdueSince"
  | "missedAfter"
  | "announceFrom"
  | "announceUntil"
  | "overdueFrom"
  | "missedFrom"
>;

/**
 * Which reminder a dose is due at `now`, if any.
 *
 * What the reminder says is the dose's resolved state, never a clock of its
 * own: GREEN and YELLOW while it is not overdue, ORANGE only while it is,
 * RED only once it is missed, for a day at most. The phase settings and the
 * reminder duration decide when the reminder comes, and can only make it
 * later than the state, not earlier.
 *
 * `snoozeOver` marks a dose the person put off and whose snooze has run out:
 * they asked to be reminded now, so the settings' delays do not apply, and
 * it counts as a follow-up, which a phone that plans the first reminder
 * itself does not have.
 */
export function reminderPhaseAt(
  slot: ReminderPhaseSlot,
  config: PhaseConfig,
  now: Date,
  snoozeOver = false,
): { phase: ReminderPhase; followUp: boolean } | null {
  const t = now.getTime();
  const windowMin = minutesBetween(slot.announceFrom, slot.announceUntil);
  const thresholds = resolvePhaseThresholds(config, windowMin);
  const reached = (from: Date, minutesAfterWindow: number) =>
    snoozeOver ||
    (t >= from.getTime() &&
      minutesBetween(slot.overdueSince, now) >= minutesAfterWindow);

  let phase: ReminderPhase | null = null;
  const state = openDoseStateAt(slot, now);
  if (state === "missed") {
    const lastCall = Math.max(
      slot.missedFrom.getTime(),
      slot.overdueSince.getTime() + thresholds.redMinAfter * 60_000,
    );
    const stale = t >= lastCall + 24 * 60 * 60_000;
    if (!stale && reached(slot.missedFrom, thresholds.redMinAfter)) {
      phase = "RED";
    }
  } else if (state === "overdue") {
    if (reached(slot.overdueFrom, thresholds.orangeMinAfter)) phase = "ORANGE";
  } else {
    phase = announcingPhase(
      minutesBetween(now, slot.announceUntil),
      minutesBetween(slot.announceFrom, now),
      thresholds,
    );
  }
  return phase
    ? {
        phase,
        followUp: snoozeOver || phase !== openingPhase(thresholds, windowMin),
      }
    : null;
}

function minutesBetween(from: Date, to: Date): number {
  return (to.getTime() - from.getTime()) / 60_000;
}

/**
 * The reminder templates and the Telegram inline-keyboard labels are
 * translated in every shipped bundle, so the resolver admits every shipped
 * locale. It used to admit only de / en, which pushed a French, Spanish,
 * Italian or Polish account an English reminder on every channel.
 */
const resolveLocale = coerceLocale;

/**
 * A span as the reminder names it: minutes up to two hours, whole hours
 * beyond, so a weekly dose reads "24 hr" and not "1440 min". The space
 * before the unit does not break.
 */
function spanLabel(minutes: number, locale: Locale): string {
  const [value, unit] =
    minutes < 120
      ? [Math.round(minutes), "minute"]
      : [Math.round(minutes / 60), "hour"];
  return getNumberFormat(resolveIntlLocale(locale), {
    style: "unit",
    unit,
    unitDisplay: "short",
  })
    .format(Number(value))
    .replace(/\s/g, "\u00a0");
}

/**
 * Get the message template for a phase, localised to the recipient
 * user. Strings live in `messages/{de,en}.json` under
 * `medicationReminders.phase*`. The reminder worker passes the user's
 * stored locale; absent / unknown locales fall back to the app default.
 *
 * v1.4: closes the "Locale-Mixing" finding (German-only Telegram / Web Push
 * templates regardless of user locale).
 */
export function getPhaseMessage(
  phase: ReminderPhase,
  medName: string,
  doseInfo: string,
  timeWindow: string,
  /** Minutes until the dose turns overdue; negative once it is. */
  minutesToOverdue: number,
  locale: Locale | string | null | undefined,
): { title: string; message: string } {
  const resolved = resolveLocale(locale);
  const translate = getServerTranslator(resolved).t;
  const t = (key: string) =>
    translate(key, {
      medName,
      doseInfo,
      timeWindow,
      duration: spanLabel(Math.abs(minutesToOverdue), resolved),
    })
      // A unit abbreviated with a period at the end of the sentence.
      .replace(/\.\.$/, ".");

  switch (phase) {
    case "GREEN":
      return {
        title: t("medicationReminders.phaseGreenTitle"),
        message: t("medicationReminders.phaseGreenMessage"),
      };
    case "YELLOW":
      return {
        title: t("medicationReminders.phaseYellowTitle"),
        message: t("medicationReminders.phaseYellowMessage"),
      };
    case "ORANGE":
      return {
        title: t("medicationReminders.phaseOrangeTitle"),
        message: t("medicationReminders.phaseOrangeMessage"),
      };
    case "RED":
      return {
        title: t("medicationReminders.phaseRedTitle"),
        message: t("medicationReminders.phaseRedMessage"),
      };
  }
}

/**
 * Get the inline keyboard for a phase. Button labels follow the user's
 * locale; callback_data values are stable English identifiers and must
 * NOT be translated (the bot dispatcher matches on them).
 */
/**
 * The resolved dose state each reminder phase announces: GREEN and YELLOW
 * fire inside the dose window, ORANGE in its overdue tail, RED once the
 * dose is missed (when a late take still counts).
 */
export function doseStateOfPhase(phase: ReminderPhase): DoseState {
  return phase === "RED" ? "missed" : phase === "ORANGE" ? "overdue" : "due";
}

export function getPhaseKeyboard(
  phase: ReminderPhase,
  medicationId: string,
  locale: Locale | string | null | undefined,
  /**
   * The person's snooze length ("Remind me later"), the one value the web
   * card and the app use too (`notificationPrefs.medication.snoozeMinutes`).
   */
  snoozeMinutes: number = DEFAULT_SNOOZE_MINUTES,
): { inline_keyboard: { text: string; callback_data: string }[][] } {
  const t = getServerTranslator(resolveLocale(locale)).t;

  // The RED phase is the resolved state `missed` (`dose-state/resolve.ts`):
  // a take recorded now still counts, late, so the take button says so and
  // the other button leaves the dose missed rather than "confirming" it.
  if (doseStateOfPhase(phase) === "missed") {
    return {
      inline_keyboard: [
        [
          {
            text: t("medicationReminders.buttonTakenLate"),
            callback_data: `taken:${medicationId}`,
          },
          {
            text: t("medicationReminders.buttonConfirm"),
            callback_data: `ack:${medicationId}`,
          },
        ],
      ],
    };
  }

  return {
    inline_keyboard: [
      [
        {
          text: t("medicationReminders.buttonTaken"),
          callback_data: `taken:${medicationId}`,
        },
      ],
      [
        {
          text: t("medicationReminders.buttonSnooze", {
            minutes: snoozeMinutes,
          }),
          callback_data: `snooze:${medicationId}:${snoozeMinutes}`,
        },
        {
          text: t("medicationReminders.buttonSkip"),
          callback_data: `skip:${medicationId}`,
        },
      ],
    ],
  };
}
