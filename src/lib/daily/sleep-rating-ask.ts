/**
 * The ask for the person's own rating of last night (`sleep_rating`), apart
 * from the policy in `asks.ts`, which ranks it and holds it to its switch.
 */
import { ASK_INTENT, askLaterKey } from "@/lib/daily/ask-intents";
import { heldHeroItemKinds } from "@/lib/dashboard/widgets/held-kinds";
import { shiftDateKey } from "@/lib/tz/format";
import type { DailyAsk } from "@/lib/daily/asks";
import type { DailyDigestInput } from "@/lib/daily/digest";
import { formatDurationMinutes } from "@/lib/i18n/duration";

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

/**
 * Last night is in and not rated yet: rate it, or later (until tomorrow,
 * when it is no longer last night). Follows its own start-page switch.
 */
export const SLEEP_RATING_ASK_KIND = "sleep_rating" as const;

/** `sleep_rating:<wakeDay>`: the ask of one night. */
export function sleepRatingAskKey(wakeDay: string): string {
  return `${SLEEP_RATING_ASK_KIND}:${wakeDay}`;
}

/**
 * Last night, to rate: the title names the night, the meta its time asleep.
 * Rate opens the five levels (`sleep.rate`); Later sets the ask aside for
 * the rest of the day, after which the night is no longer last night.
 */
export function buildSleepRatingAsk(
  t: Translate,
  day: string,
  asleepMinutes: number,
): DailyAsk {
  const itemKey = sleepRatingAskKey(day);
  return {
    kind: SLEEP_RATING_ASK_KIND,
    tier: "due",
    itemKey,
    title: t("daily.ask.sleepTitle"),
    body: formatDurationMinutes(asleepMinutes, t),
    subject: null,
    actions: [
      { labelKey: "daily.action.rate", intent: ASK_INTENT.sleepRate },
      {
        labelKey: "daily.action.later",
        intent: `${ASK_INTENT.later}:${askLaterKey(day, itemKey)}`,
      },
    ],
    learnMore: null,
  };
}

/**
 * The digest's sleep ask: only while last night is in (its wake day is
 * today), the sleep module is on and the loader opened it (the night is not
 * rated, the question not paused, the reader one it may be put to).
 */
export function sleepRatingAskFor(
  input: Pick<
    DailyDigestInput,
    "modules" | "lastNight" | "sleepAskOpen" | "todayLocalDate"
  >,
  t: Translate,
): DailyAsk | null {
  const night = input.lastNight.sleep;
  if (input.modules.sleep === false || !night) return null;
  if (input.sleepAskOpen !== true) return null;
  return buildSleepRatingAsk(t, input.todayLocalDate, night.minutes);
}

/** "Later" this many times within {@link SLEEP_ASK_PAUSE_DAYS} pauses it. */
export const SLEEP_ASK_PAUSE_AFTER = 3;
/** The window the Laters are counted in, today included. */
export const SLEEP_ASK_PAUSE_DAYS = 14;

/**
 * Whether the question rests: {@link SLEEP_ASK_PAUSE_AFTER} "Later" on it
 * within the last {@link SLEEP_ASK_PAUSE_DAYS} days, and no night rated since
 * the first of them. It asks again once the oldest of those leaves the
 * window, or as soon as a night is rated anywhere (the night card).
 */
export function sleepAskPaused(args: {
  today: string;
  /** Days the question was set aside with "Later" (`YYYY-MM-DD`). */
  laterDays: readonly string[];
  /** Wake days rated within the window. */
  ratedDays: readonly string[];
}): boolean {
  const from = shiftDateKey(args.today, -(SLEEP_ASK_PAUSE_DAYS - 1));
  const later = args.laterDays.filter((d) => d >= from && d <= args.today);
  if (later.length < SLEEP_ASK_PAUSE_AFTER) return false;
  const first = later.reduce((a, b) => (a < b ? a : b));
  return !args.ratedDays.some((d) => d >= first);
}

/**
 * Who the question is put to: the reader on their own record (a delegate's
 * "own rating" would be someone else's night), in the browser, or an app that
 * names `sleep_rating` in `X-HealthLog-Hero-Item-Kinds`, so a build that has
 * no picker for it never shows a button that does nothing.
 */
export function offersSleepAsk(args: {
  authMethod: "cookie" | "bearer";
  grantId: string | null;
  declared: string | null;
}): boolean {
  if (args.grantId !== null) return false;
  return !heldHeroItemKinds(args.authMethod, args.declared).includes(
    SLEEP_RATING_ASK_KIND,
  );
}
