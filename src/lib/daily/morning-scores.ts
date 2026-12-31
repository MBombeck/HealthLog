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
import { deviceRecoveryBand } from "@/lib/analytics/score/shared";
import { countsAgainst } from "@/lib/insights/derived/readiness-parts";
import { resolveHeroRings } from "@/lib/dashboard/hero-rings";
import type { HeroRingId } from "@/lib/dashboard-layout";
import type { CyclePhase } from "@/lib/cycle/types";
import type { TodayCycleRead } from "@/lib/cycle/today-verdict";
import type { CycleRingState } from "@/lib/dashboard/hero-rings";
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

/**
 * The metric a readiness contributor links to when it read no single
 * measurement. A part that did carries its own `measure` (the resting heart
 * rate part reads the night's pulse, HRV the account's measure), and its
 * line links there; the dampers are never named (`heaviestDeductions`).
 */
export const CONTRIBUTOR_METRIC: Partial<
  Record<MorningReadinessComponent["key"], string>
> = {
  rhr: "RESTING_HEART_RATE",
  sleep: "sleep_score",
  respiratory: "RESPIRATORY_RATE",
  mood: "mood",
  load: "strain_score",
  sleepDebt: "sleep",
};

/**
 * The contributors holding readiness back, largest weighted deduction first.
 * One at 100 or within the person's usual range is never named
 * (`countsAgainst`).
 */
export function heaviestDeductions(
  components: readonly MorningReadinessComponent[],
): MorningReadinessComponent[] {
  return components
    .filter(countsAgainst)
    .filter((c) => c.weight > 0)
    .sort((a, b) => b.weight * (100 - b.value) - a.weight * (100 - a.value));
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
function withValue<T extends DailyMorningScore>(tile: T | null): T | null {
  return tile && hasScoreValue(tile.ring.score) ? tile : null;
}

/**
 * The device's own recovery score of today, on its 0 to 100 scale. A vendor's
 * number keeps its own scale's meaning: its band is the vendor's own zones
 * where it publishes them (`deviceRecoveryBand`), none otherwise; a score on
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
      band: deviceRecoveryBand(value.source, value.value),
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

/** The morning's cycle facts: whether the ring may show, and its read. */
export interface MorningCycleInput {
  cycleRing: CycleRingState;
  /** `readTodayCycle`, read only when the ring is chosen. */
  cycle: TodayCycleRead | null;
}

/**
 * 1.51: the cycle ring. `ring.score` is the progress through the current
 * cycle (day of expected length, at most 100), with no band; `cycle` carries
 * the facts the cycle page shows. Never served under the discreet mode.
 */
export interface DailyMorningCycleScore extends DailyMorningScore {
  cycle: {
    /** 1-based day of the current cycle. */
    day: number;
    /** The cycle page's phase for today; null while it is still learning. */
    phase: CyclePhase | null;
    /** The forecast's next period start (`YYYY-MM-DD`), or null. */
    nextStart: string | null;
  };
}

/**
 * Today's place in the cycle, from the cycle page's own read
 * (`readTodayCycle`): the ring is the progress through the cycle's expected
 * length (`expectedLength`), with no band, and the line the cycle day. Only while the ring may
 * be offered, so never under the discreet mode.
 */
function cycleTile(
  input: MorningInput,
  t: Translate,
): DailyMorningCycleScore | null {
  const cycle = input.cycle;
  if (input.cycleRing !== "offered" || !cycle) return null;
  const length = cycle.expectedLength;
  if (!(length > 0)) return null;
  return {
    shortLabel: t("nav.cycle"),
    ring: {
      score: Math.min(100, Math.round((cycle.dayOfCycle / length) * 100)),
      band: null,
      fresh: true,
      asOfDay: input.todayKey,
    },
    line: t("daily.todayFact.cycle.dayOnly", { day: cycle.dayOfCycle }),
    href: pageHref("cycle"),
    cycle: {
      day: cycle.dayOfCycle,
      phase: cycle.phase,
      nextStart: cycle.nextPeriodStart,
    },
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
    cycle: withValue(cycleTile(input, t)),
  };
}

/**
 * The score row's rings as both clients draw them: `shown` the chosen rings
 * with a value, in order, filled to three (`resolveHeroRings`); `choices`
 * what the picker offers; `chosen` the stored choice, in order. Neither client works this out for itself.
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
    // The Health score is the snapshot's, the value the digest serves.
    HEALTH_SCORE: hasScoreValue(input.healthScore),
    SLEEP_SCORE: scores.sleep,
    READINESS: scores.readiness,
    RECOVERY_SCORE: scores.recovery,
    MED_COMPLIANCE: scores.medications,
    CYCLE: scores.cycle,
  };
  return {
    scores,
    heroRings: resolveHeroRings(
      input.heroRingOrder,
      (id) => Boolean(tile[id]),
      input.cycleRing,
    ),
  };
}
