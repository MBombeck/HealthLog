/**
 * The start page's sleep and readiness tiles (`DailyMorning.scores`), each
 * only with a value (`@/lib/scores/shown`), and
 * the two readings they share with the morning's cards: whether last night
 * is scored, and what holds readiness back. Pure; worded through `t`.
 */
import { isLastNight } from "@/lib/sleep/last-night";
import { formatDurationMinutes } from "@/lib/i18n/duration";
import { pageHref } from "@/lib/links/hrefs";
import { metricHref } from "@/lib/links/metric-hrefs";
import { metricName } from "@/lib/measurements/type-label-keys";
import { scoreShortLabel } from "@/lib/scores/registry";
import { hasScoreValue } from "@/lib/scores/shown";
import { resolveHeroRings } from "@/lib/dashboard/hero-rings";
import type { HeroRingId } from "@/lib/dashboard-layout";
import type {
  DailyMorning,
  DailyMorningRing,
  DailyMorningScore,
  Facts,
  MorningInput,
  MorningReadinessComponent,
} from "@/lib/daily/morning";

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

function moduleOn(input: MorningInput, key: "sleep"): boolean {
  return input.modules[key] !== false;
}

export const CONTRIBUTOR_LABEL_KEY: Record<
  MorningReadinessComponent["key"],
  string
> = {
  rhr: "insights.derived.composite.READINESS.component.rhr",
  hrv: "insights.derived.composite.READINESS.component.hrv",
  // The sleep contributor is the sleep score, and is called that.
  sleep: "insights.derived.composite.SLEEP_SCORE.title",
  respiratory: "insights.derived.composite.READINESS.component.respiratory",
  mood: "insights.derived.composite.READINESS.component.mood",
  load: "insights.derived.composite.READINESS.component.load",
  sleepDebt: "insights.derived.composite.READINESS.component.sleepDebt",
  temperature: "insights.derived.composite.READINESS.component.temperature",
  spo2: "insights.derived.composite.READINESS.component.spo2",
};

/** The metric each readiness contributor is read from. */
export const CONTRIBUTOR_METRIC: Record<
  MorningReadinessComponent["key"],
  string
> = {
  rhr: "RESTING_HEART_RATE",
  hrv: "HEART_RATE_VARIABILITY",
  sleep: "sleep_score",
  respiratory: "RESPIRATORY_RATE",
  mood: "mood",
  load: "strain_score",
  sleepDebt: "sleep",
  temperature: "WRIST_TEMPERATURE",
  spo2: "OXYGEN_SATURATION",
};

/**
 * The contributors holding readiness back, largest weighted deduction first.
 * A contributor at 100 deducts nothing and is never named.
 */
export function heaviestDeductions(
  components: readonly MorningReadinessComponent[],
): MorningReadinessComponent[] {
  return components
    .filter((c) => c.value !== null && c.weight > 0 && c.value < 100)
    .sort(
      (a, b) =>
        b.weight * (100 - (b.value as number)) -
        a.weight * (100 - (a.value as number)),
    );
}

/**
 * Whether the night card carries last night's sleep score ring: only when
 * last night is in (`resolveLastNight`), never beside "not in yet".
 */
export function lastNightScored(input: MorningInput): boolean {
  return (
    input.modules.sleep !== false &&
    input.sleep !== null &&
    input.sleepScore !== null &&
    isLastNight(
      { night: input.sleepScore.night, asleepMinutes: input.sleep.minutes },
      input.todayKey,
    )
  );
}

/** A readiness part's name in the tile's one-line form. */
function contributorShortName(
  key: MorningReadinessComponent["key"],
  t: Translate,
): string {
  switch (key) {
    case "rhr":
      return metricName("RESTING_HEART_RATE", t).short;
    case "respiratory":
      return metricName("RESPIRATORY_RATE", t).short;
    case "mood":
      return t("dashboard.moodShort");
    default:
      return t(CONTRIBUTOR_LABEL_KEY[key]);
  }
}

function sleepScoreTile(
  input: MorningInput,
  facts: Facts,
  t: Translate,
): DailyMorningScore | null {
  if (!moduleOn(input, "sleep")) return null;
  const score = input.sleepScore;
  // Only last night's score is a value for the tile.
  if (score === null || !lastNightScored(input)) return null;
  const ring: DailyMorningRing = {
    score: Math.round(score.score),
    band: score.band,
    fresh: true,
    asOfDay: score.night,
  };
  const line = facts.sleep
    ? formatDurationMinutes(Math.round(facts.sleep.minutes), t)
    : null;
  return {
    shortLabel: scoreShortLabel("SLEEP_SCORE", t),
    ring,
    line,
    href: metricHref("sleep_score") ?? pageHref("insights"),
  };
}

function readinessScoreTile(
  input: MorningInput,
  facts: Facts,
  t: Translate,
): DailyMorningScore | null {
  const readiness = facts.readiness;
  if (!readiness) return null;
  const href = metricHref("readiness") ?? pageHref("insights");
  const shortLabel = scoreShortLabel("READINESS", t);
  // A readiness that is not today's is no value for the tile.
  if (!readiness.fresh) return null;
  const banded = facts.restMode === null;
  // The heaviest pull on the score, named as the card names it; the sleep
  // score has its own tile beside this one, so it is not named twice.
  const pull = heaviestDeductions(readiness.components).find(
    (c) => !(lastNightScored(input) && c.key === "sleep"),
  );
  // Compact, one line on the tile: the short name and the part score.
  const line = pull
    ? t("daily.morningCard.contributorShort", {
        name: contributorShortName(pull.key, t),
        value: Math.round(pull.value as number),
      })
    : banded
      ? t(`daily.morningCard.readinessBand.${readiness.band}`)
      : null;
  return {
    shortLabel,
    ring: {
      score: Math.round(readiness.score),
      band: banded ? readiness.band : null,
      fresh: true,
      asOfDay: readiness.asOfDay,
    },
    line,
    href,
  };
}

/** A tile only with a value (`hasScoreValue`): no empty or stale ring. */
function withValue(tile: DailyMorningScore | null): DailyMorningScore | null {
  return tile && hasScoreValue(tile.ring.score) ? tile : null;
}

/**
 * The device's own recovery score of today, on its 0 to 100 scale. A vendor's
 * number keeps its own scale's meaning, so it carries no band; a score on
 * another scale (Polar's 1 to 6) is no ring.
 */
function recoveryTile(
  input: MorningInput,
  t: Translate,
): DailyMorningScore | null {
  const value = input.recoverySourceValues.find((v) => v.scaleMax === 100);
  if (!value) return null;
  return {
    shortLabel: scoreShortLabel("RECOVERY_SCORE", t),
    ring: {
      score: Math.round(value.value),
      band: null,
      fresh: true,
      asOfDay: input.todayKey,
    },
    line: value.label,
    href: metricHref("recovery") ?? pageHref("insights"),
  };
}

/** Today's doses taken of those scheduled: green once all are taken. */
function medicationsTile(
  input: MorningInput,
  t: Translate,
): DailyMorningScore | null {
  if (input.modules.medications === false || input.dosesToday <= 0) return null;
  const taken = Math.min(input.dosesTaken, input.dosesToday);
  return {
    shortLabel: t("dashboard.medications"),
    ring: {
      score: Math.round((taken / input.dosesToday) * 100),
      band: taken >= input.dosesToday ? "green" : "yellow",
      fresh: true,
      asOfDay: input.todayKey,
    },
    line: `${taken}/${input.dosesToday}`,
    href: pageHref("medications"),
  };
}

/** Every score tile, from the morning's one set of facts. */
export function buildMorningScores(
  input: MorningInput,
  facts: Facts,
  t: Translate,
): DailyMorning["scores"] {
  return {
    sleep: withValue(sleepScoreTile(input, facts, t)),
    readiness: withValue(readinessScoreTile(input, facts, t)),
    recovery: withValue(recoveryTile(input, t)),
    medications: withValue(medicationsTile(input, t)),
  };
}

/**
 * The score row's rings as both clients draw them: `shown` the chosen rings
 * with a value, in order; `choices` what the picker offers; `chosen` the
 * stored three. Neither client works this out for itself.
 */
export interface MorningHeroRings {
  chosen: HeroRingId[];
  shown: HeroRingId[];
  choices: HeroRingId[];
}

/** The tiles with the rings resolved from them. */
export function withHeroRings(
  input: MorningInput,
  scores: DailyMorning["scores"],
): Pick<DailyMorning, "scores" | "heroRings"> {
  const tile: Record<HeroRingId, unknown> = {
    // The Health score is the digest's: the row always carries the ring and
    // the client draws it only with the digest's value (`scoresWithValue`).
    HEALTH_SCORE: true,
    SLEEP_SCORE: scores.sleep,
    READINESS: scores.readiness,
    RECOVERY_SCORE: scores.recovery,
    MED_COMPLIANCE: scores.medications,
  };
  return {
    scores,
    heroRings: resolveHeroRings(input.heroRingsStored, (id) =>
      Boolean(tile[id]),
    ),
  };
}
