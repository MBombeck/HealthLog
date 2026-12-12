/**
 * The ask for the person's own rating of last night (`sleep_rating`), apart
 * from the policy in `asks.ts`, which ranks it and holds it to its switch.
 */
import { ASK_INTENT, askLaterKey } from "@/lib/daily/ask-intents";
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
 * today), the sleep module is on and nothing rated the night yet.
 */
export function sleepRatingAskFor(
  input: Pick<
    DailyDigestInput,
    "modules" | "lastNight" | "sleepRatedToday" | "todayLocalDate"
  >,
  t: Translate,
): DailyAsk | null {
  const night = input.lastNight.sleep;
  if (input.modules.sleep === false || !night) return null;
  if (input.sleepRatedToday !== false) return null;
  return buildSleepRatingAsk(t, input.todayLocalDate, night.minutes);
}
