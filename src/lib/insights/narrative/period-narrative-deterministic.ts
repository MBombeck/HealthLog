/**
 * v1.12.12 — deterministic, non-AI period-narrative fallback (iOS H2).
 *
 * The period-retrospective card depends on a generated narrative row. For an
 * account with no usable AI provider (or before the first AI warm completes)
 * that row never appears and the card stays empty. This module composes a
 * short, factual, strictly NON-CAUSAL summary from the SAME structured
 * `PeriodNarrativeContext` the AI prompt is built from — no provider call —
 * so the card is never empty for an active account (and the no-key demo
 * fills too).
 *
 * Persisted with `providerType = "deterministic"` so a later AI warm replaces
 * it in place; the read route is unchanged (same envelope, same prose field).
 *
 * The sentences are in the bundles (`serverText.periodNarrative`) and each
 * metric carries the name every other surface gives it. The names stand in a
 * list after a colon, so no language has to inflect them.
 */
import { resolveIntlLocale } from "@/lib/format-locale";
import type { Locale } from "@/lib/i18n/config";
import {
  getServerTranslator,
  type ServerTranslator,
} from "@/lib/i18n/server-translator";
import { metricName } from "@/lib/measurements/type-label-keys";
import type { PeriodNarrativeContext, MetricDelta } from "./period-narrative";
import { NBSP } from "@/lib/format/unit-join";
import { isWholeNumberMetric } from "@/lib/measurements/value-domain";

/** Marker stored in `InsightNarrative.providerType` for a fallback row. */
export const DETERMINISTIC_PROVIDER_TYPE = "deterministic" as const;

/**
 * Whether a stale or missing narrative may be warmed. With AI available the
 * warm writes model prose over whatever is stored. Without it the warm writes
 * the deterministic narrative, which may replace nothing or an older
 * deterministic row, never a hidden model-written one (turning AI back on
 * brings that back). `storedProviderType` is the stored row's marker, and
 * `undefined` when there is no row at all.
 */
export function narrativeMayWarm(
  aiAvailable: boolean,
  storedProviderType: string | null | undefined,
): boolean {
  if (aiAvailable) return true;
  return (
    storedProviderType === undefined ||
    storedProviderType === DETERMINISTIC_PROVIDER_TYPE
  );
}

type Translate = ServerTranslator["t"];

/** The two halves of a blood pressure and mood have no list name of their own. */
const NAME_KEYS: Readonly<Partial<Record<string, string>>> = {
  BLOOD_PRESSURE_SYS: "serverText.metricLabels.systolicBloodPressure",
  BLOOD_PRESSURE_DIA: "serverText.metricLabels.diastolicBloodPressure",
  MOOD: "serverText.targetLabels.mood",
};

function labelFor(type: string, t: Translate): string {
  const key = NAME_KEYS[type];
  return key ? t(key) : metricName(type, t).full;
}

/**
 * Fraction digits a change is written with. Counts, blood pressure, heart
 * rate, heart-rate variability, SpO2 and breathing rate are whole numbers on
 * every screen (`isWholeNumberMetric`); weight, body fat, sleep hours, glucose
 * and anything else carry one decimal, in whichever unit the reader chose.
 */
function fractionDigitsFor(type: string): number {
  return isWholeNumberMetric(type) ? 0 : 1;
}

/**
 * A signed number in the reader's notation: decimal mark and digit grouping
 * of the locale, a typographic minus, `digits` fraction digits at most.
 */
function fmtSigned(
  n: number,
  locale: Locale,
  digits: number,
  style: "decimal" | "percent" = "decimal",
): string {
  const factor = 10 ** digits;
  const rounded = Math.round(Math.abs(n) * factor) / factor;
  const sign = rounded === 0 ? "±" : n > 0 ? "+" : "−"; // U+2212 minus
  const body = new Intl.NumberFormat(resolveIntlLocale(locale), {
    style,
    maximumFractionDigits: digits,
  }).format(style === "percent" ? rounded / 100 : rounded);
  return `${sign}${body}`;
}

/**
 * A delta is "notable" when it has a computable change that survives the
 * rounding it is written with: "+0 mmHg" is no change to report.
 */
function isNotable(d: MetricDelta): boolean {
  if (d.delta === null) return false;
  const factor = 10 ** fractionDigitsFor(d.type);
  return Math.round(Math.abs(d.delta) * factor) !== 0;
}

/** Rank notable deltas by relative magnitude (percent), falling back to abs. */
function rankDeltas(deltas: MetricDelta[]): MetricDelta[] {
  return deltas
    .filter(isNotable)
    .slice()
    .sort((a, b) => {
      const ap = a.deltaPercent !== null ? Math.abs(a.deltaPercent) : null;
      const bp = b.deltaPercent !== null ? Math.abs(b.deltaPercent) : null;
      if (ap !== null && bp !== null) return bp - ap;
      if (ap !== null) return -1;
      if (bp !== null) return 1;
      return Math.abs(b.delta ?? 0) - Math.abs(a.delta ?? 0);
    });
}

function deltaPhrase(d: MetricDelta, locale: Locale, t: Translate): string {
  // A step count has no unit symbol; its name says what is counted.
  const unit = d.unit ? `${NBSP}${d.unit}` : "";
  const amount = `${fmtSigned(d.delta as number, locale, fractionDigitsFor(d.type))}${unit}`;
  // One bracket: the change and its percent side by side, not nested.
  const pct =
    d.deltaPercent !== null && Math.round(d.deltaPercent * 10) !== 0
      ? `, ${fmtSigned(d.deltaPercent, locale, 1, "percent")}`
      : "";
  return `${labelFor(d.type, t)} (${amount}${pct})`;
}

/**
 * Compose the deterministic narrative prose. Always returns a non-empty,
 * factual paragraph for a ready context: a one-line read of the period opens
 * (v1.28.40, no number in it), the changes follow, then any vitals that moved
 * out of their usual range, then an honest, non-causal mention of how many
 * statistical associations were noted. Says the period held steady when
 * nothing moved.
 */
export function buildDeterministicNarrative(
  context: PeriodNarrativeContext,
  locale: Locale,
): string {
  const { t } = getServerTranslator(locale);
  const say = (key: string, params?: Record<string, string | number>) =>
    t(`serverText.periodNarrative.${key}`, params);
  const list = (items: string[]) =>
    new Intl.ListFormat(resolveIntlLocale(locale)).format(items);

  const ranked = rankDeltas(context.metricDeltas).slice(0, 3);
  const sentences =
    ranked.length > 0
      ? [
          say(`${context.period}Moving`),
          say(`${context.period}Changes`, {
            list: list(ranked.map((d) => deltaPhrase(d, locale, t))),
          }),
        ]
      : [say(`${context.period}Calm`), say(`${context.period}Steady`)];

  const movedOut = context.bandTransitions.filter((b) => b.movedOut);
  for (const direction of ["above", "below"] as const) {
    const names = movedOut
      .filter((b) => (b.direction === "above") === (direction === "above"))
      .map((b) => labelFor(b.type, t));
    if (names.length > 0) sentences.push(say(direction, { list: list(names) }));
  }

  if (context.drivers.length > 0) {
    sentences.push(say("associations", { count: context.drivers.length }));
  }

  return sentences.join(" ");
}
