/**
 * Reminder phase resolution logic.
 * Determines which reminder a dose is due, from the dose's resolved state
 * and the person's reminder timing.
 */

import { doseSuffix, type NamedDose } from "@/lib/telegram-dose-button";
import { doseTranslator } from "@/lib/medications/dose-state/terms";
import { formatDose } from "@/lib/medications/format-dose";
import {
  openDoseStateAt,
  type DoseState,
} from "@/lib/medications/dose-state/resolve";
import { slotDoseText, type SlotDose } from "@/lib/medications/slot-dose-text";
import type { ReminderSlot } from "@/lib/medications/scheduling/reminder-slots";
import type {
  PhaseConfig,
  PhaseMode,
} from "@/lib/medications/reminder-phase-config";
import { coerceLocale, type Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import {
  makeFormatters,
  resolveIntlLocale,
  type DateFormatPreference,
  type TimeFormatPreference,
} from "@/lib/format-locale";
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
  | "repeatAt"
>;

/** The reminder tick comes every quarter of an hour. */
const TICK_MS = 15 * 60_000;

/**
 * Which reminder a dose is due at `now`, if any.
 *
 * What the reminder says is the dose's resolved state, never a clock of its
 * own: GREEN and YELLOW while it is not overdue, ORANGE only while it is,
 * RED only once it is missed, for a day at most. The phase settings and the
 * reminder duration decide when the reminder comes, and can only make it
 * later than the state, not earlier.
 *
 * `snoozedAt` is when the person put this dose off, given once that snooze
 * has run out: they asked to be reminded now, so nothing delays it, not the
 * settings and not a dose time still ahead. `again` says the reminder repeats
 * what was already said, or comes ahead of it, for the snooze's sake.
 *
 * A dose counted from the last one stays open until it is answered, and the list
 * shows it overdue. From a whole rhythm after it was due the overdue reminder
 * comes once at each of the plan's times (`repeatAt`), for a day at most, and
 * nothing else does: every later one asks for the same dose.
 *
 * `followUp` is false for the reminder that announces the dose, the one a
 * phone planning its own reminders has already.
 */
export function reminderPhaseAt(
  slot: ReminderPhaseSlot,
  config: PhaseConfig,
  now: Date,
  snoozedAt: Date | null = null,
): { phase: ReminderPhase; followUp: boolean; again: boolean } | null {
  const t = now.getTime();
  const windowMin = minutesBetween(slot.announceFrom, slot.announceUntil);
  const thresholds = resolvePhaseThresholds(config, windowMin);
  const reached = (from: Date, minutesAfterWindow: number) =>
    snoozedAt !== null ||
    (t >= from.getTime() &&
      minutesBetween(slot.overdueSince, now) >= minutesAfterWindow);
  const again = snoozedAt !== null;

  if (slot.repeatAt) {
    const isStale = t >= slot.repeatAt.getTime() + 24 * 60 * 60_000;
    return !isStale || again
      ? { phase: "ORANGE", followUp: true, again }
      : null;
  }

  const state = openDoseStateAt(slot, now);
  if (state === "missed") {
    const lastCall = Math.max(
      slot.missedFrom.getTime(),
      slot.overdueSince.getTime() + thresholds.redMinAfter * 60_000,
    );
    const stale = t >= lastCall + 24 * 60 * 60_000;
    return !stale && reached(slot.missedFrom, thresholds.redMinAfter)
      ? { phase: "RED", followUp: true, again }
      : null;
  }
  if (state === "overdue") {
    return reached(slot.overdueFrom, thresholds.orangeMinAfter)
      ? { phase: "ORANGE", followUp: true, again }
      : null;
  }

  const announcedAt = (at: Date) =>
    announcingPhase(
      minutesBetween(at, slot.announceUntil),
      minutesBetween(slot.announceFrom, at),
      thresholds,
    );
  const phase = announcedAt(now);
  if (snoozedAt === null) {
    return (
      phase && {
        phase,
        followUp: phase !== openingPhase(thresholds, windowMin),
        again,
      }
    );
  }
  if (phase === null) return { phase: "YELLOW", followUp: true, again };
  return {
    phase,
    // The announcement itself only at the tick that reaches it.
    followUp: announcedAt(new Date(t - TICK_MS)) !== null,
    // Put off before anything was said: this is still the first time.
    again: announcedAt(snoozedAt) !== null,
  };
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
export function spanLabel(minutes: number, locale: Locale): string {
  const inHours = minutes >= 120;
  return getNumberFormat(resolveIntlLocale(locale), {
    style: "unit",
    unit: inHours ? "hour" : "minute",
    unitDisplay: "short",
  })
    .format(Math.round(inHours ? minutes / 60 : minutes))
    .replace(/\s/g, "\u00a0");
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
  /** The amount of the slot reminded about (`slot-dose.ts`). */
  slotDose: SlotDose | null,
  timeWindow: string,
  /** Minutes until the dose turns overdue; negative once it is. */
  minutesToOverdue: number,
  locale: Locale | string | null | undefined,
): { title: string; message: string } {
  const resolved = resolveLocale(locale);
  const translate = getServerTranslator(resolved).t;
  const doseInfo = slotDoseText(slotDose, translate, resolved);
  const t = (key: string) =>
    translate(key, {
      medName,
      doseInfo: formatDose(doseInfo, translate, resolved),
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
  /** The form the API shows (`shownDeliveryForm`): a cream is applied. */
  deliveryForm?: string | null,
  /** The dose the message is about: its buttons answer that one for good. */
  dose?: NamedDose | null,
): { inline_keyboard: { text: string; callback_data: string }[][] } {
  const t = doseTranslator(
    getServerTranslator(resolveLocale(locale)).t,
    deliveryForm,
  );

  const named = doseSuffix(dose);

  // The RED phase is the resolved state `missed` (`dose-state/resolve.ts`):
  // a take recorded now still counts, late, so the take button says so and
  // the other button leaves the dose missed rather than "confirming" it.
  if (doseStateOfPhase(phase) === "missed") {
    return {
      inline_keyboard: [
        [
          {
            text: t("medicationReminders.buttonTakenLate"),
            callback_data: `taken:${medicationId}${named}`,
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
          callback_data: `taken:${medicationId}${named}`,
        },
      ],
      [
        {
          text: t("medicationReminders.buttonSnooze", {
            minutes: snoozeMinutes,
          }),
          callback_data: `snooze:${medicationId}:${snoozeMinutes}${named}`,
        },
        {
          text: t("medicationReminders.buttonSkip"),
          callback_data: `skip:${medicationId}${named}`,
        },
      ],
    ],
  };
}
