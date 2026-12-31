/**
 * The sentences of the correlation scan, in the reader's language.
 *
 * One template per kind of pair (next day, same day, overnight) and tier, one
 * caution for all of them. The finding alone is what a page lists; the whole
 * sentence closes with the caution and is what an app, the Coach and the
 * narrative carry, where nothing around it says so.
 */
import { type Locale } from "@/lib/i18n/config";
import { translateOrNull } from "@/lib/i18n/translate-code";
import { SYMPTOM_CHANNEL_PREFIX } from "@/lib/symptoms/shared";

import {
  CUSTOM_METRIC_CHANNEL_PREFIX,
  FACTOR_CHANNEL_PREFIX,
  NUTRIENT_CHANNEL_PREFIX,
  nutrientChannelName,
} from "./correlation-channels";
import type { ConfidenceTier } from "./correlation-discovery";

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

/** A channel the person named: its label is their word, never a plain noun. */
const isUserNamed = (key: string) =>
  key.startsWith(CUSTOM_METRIC_CHANNEL_PREFIX) ||
  key.startsWith(SYMPTOM_CHANNEL_PREFIX);

/** The catalogue's name of a rated mood factor, or its key in words. */
function factorName(key: string, t: Translate): string {
  const code = key.slice(FACTOR_CHANNEL_PREFIX.length).toLowerCase();
  const camel = code.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());
  return translateOrNull(t, `mood.tag.${camel}`) ?? code.replace(/[_-]/g, " ");
}

/**
 * How a sentence names a channel. A name the person gave stands in quotation
 * marks inside a frame of its language ("der Wert für „Kaffee“"), because it
 * can be any word in any case; a key nothing names reads in plain words.
 */
export function channelInSentence(
  key: string,
  label: string | undefined,
  t: Translate,
  locale: Locale,
): string {
  if (label !== undefined) {
    return isUserNamed(key)
      ? t("insights.correlation.channelCustom", { name: label })
      : label;
  }
  if (key.startsWith(FACTOR_CHANNEL_PREFIX)) {
    return t("insights.correlation.channelFactor", {
      factor: factorName(key, t),
    });
  }
  if (key.startsWith(NUTRIENT_CHANNEL_PREFIX)) {
    return nutrientChannelName(key, t, locale);
  }
  return (
    translateOrNull(t, `insights.correlation.channel.${key}`) ??
    key.replace(/_/g, " ").toLowerCase()
  );
}

const directionWord = (r: number, t: Translate) =>
  t(`insights.correlation.direction.${r < 0 ? "lower" : "higher"}`);

/** The finding of a daily pair, and the finding with the caution behind it. */
export function pairSentences(
  pair: {
    behaviour: string;
    outcome: string;
    behaviourLabel?: string;
    outcomeLabel?: string;
    r: number;
    tier: ConfidenceTier;
    lagDays: number;
    phrasing?: "overnight";
  },
  t: Translate,
  locale: Locale,
): { finding: string; interpretation: string } {
  // Lag 0 is the averaged same-day window of the exposure channels; the
  // overnight room climate reads as "on nights with"; the rest is next-day.
  const kind =
    pair.phrasing === "overnight"
      ? "dailyOvernight"
      : pair.lagDays === 0
        ? "dailySameDay"
        : "daily";
  const finding = t(`insights.correlation.${kind}.${pair.tier}`, {
    behaviour: channelInSentence(
      pair.behaviour,
      pair.behaviourLabel,
      t,
      locale,
    ),
    outcome: channelInSentence(pair.outcome, pair.outcomeLabel, t, locale),
    direction: directionWord(pair.r, t),
  });
  // Chinese sets no space between sentences.
  const gap = locale === "zh-CN" ? "" : " ";
  return {
    finding,
    interpretation: `${finding}${gap}${t("insights.correlation.caution")}`,
  };
}

/**
 * The sentence for a lab value and the period around its draws. A faint pair
 * keeps its own words, and the advice to raise it with a clinician stays in
 * both.
 */
export function labSentence(
  pair: { lab: string; outcome: string; r: number; tier: ConfidenceTier },
  t: Translate,
  locale: Locale,
): string {
  return t(
    `insights.correlation.lab.${pair.tier === "faint" ? "faint" : "default"}`,
    {
      // The analyte is the person's own name for it, kept as written.
      lab: pair.lab.replace(/^LAB:/, ""),
      outcome: channelInSentence(pair.outcome, undefined, t, locale),
      direction: directionWord(pair.r, t),
    },
  );
}
