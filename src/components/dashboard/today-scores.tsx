"use client";

/**
 * The score row on the start page: the rings the person chose, in their
 * order (`DailyMorning.heroRings.shown`), each one link to its page; by
 * default the Health score, last night's sleep score and today's readiness.
 *
 * Wide (the tile strip below fits four or more columns): one tile per score,
 * each two strip columns wide, so at six columns its edges sit on the strip's
 * gutters; each is a `ScoreRingTile` (wide): the ring, the short name, the
 * band word and one line. Narrow (the strip is two or three columns): one
 * tile with the three rings side by side, their names and band words under
 * them, no dividers. Every ring is coloured by its band (concept B).
 * Both faces are in the markup; the one not shown is `display: none`, out of
 * the accessibility tree.
 *
 * Nothing is decided here. The Health score is the digest's, the sleep and
 * readiness tiles the morning's (`DailyMorning.scores`), worded and resolved
 * on the server. A score appears only with a value (`@/lib/scores/shown`):
 * without one it has no tile, and the row holds the rest. From four rings on
 * the same grid wraps: two by two for four, three to a row beyond.
 *
 * `line` is still resolved: it feeds the rings' accessible names, and the
 * morning payload's `line` is read by the iOS client too, so the server
 * keeps serving it; this row only stops painting it. A score the
 * record does not produce has no tile.
 */
import { RecordLink } from "@/components/layout/record-link";
import {
  BatteryCharging,
  Droplets,
  Gauge,
  HeartPulse,
  Moon,
  Pill,
  type LucideIcon,
} from "lucide-react";

import { ScoreRing } from "@/components/insights/derived/score-ring";
import { ScoreRingTile } from "@/components/insights/derived/score-ring-tile";
import type { ScoreBand } from "@/components/insights/derived/band-tokens";
import { Skeleton } from "@/components/ui/skeleton";
import { TrendTile } from "@/components/ui/trend-tile";
import type { Locale } from "@/lib/i18n/config";
import { useTranslations } from "@/lib/i18n/context";
import { pluralKey } from "@/lib/i18n/plural";
import { pageHref } from "@/lib/links/hrefs";
import { metricHref } from "@/lib/links/metric-hrefs";
import { scoreShortLabel } from "@/lib/scores/registry";
import { scoresWithValue } from "@/lib/scores/shown";
import { cn } from "@/lib/utils";
import type { DailyDigest } from "@/lib/daily/digest";
import type { DailyMorning, DailyMorningScore } from "@/lib/daily/morning";
import type { DailyMorningCycleScore } from "@/lib/daily/morning-scores";

/** One tile, resolved for display. */
export interface ScoreTileView {
  id: "health" | "sleep" | "readiness" | "recovery" | "medications" | "cycle";
  label: string;
  /** The name under a ring in the narrow tile. */
  shortLabel: string;
  icon: LucideIcon;
  href: string;
  /** Null: no number (not fresh, or not enough data yet). */
  score: number | null;
  band: ScoreBand | undefined;
  /** A past value exists: the stale face ("—", "not from today"). */
  stale: boolean;
  line: string | null;
  /**
   * What the ring's centre shows instead of the score: the dose tally
   * ("1/3"), the cycle day ("12").
   */
  valueText?: string;
}

type Translate = ReturnType<typeof useTranslations>["t"];

/** The Health score's one meta line: the band setter, else the move, else how long it held, else what it rests on. */
function healthLine(
  score: DailyDigest["score"],
  t: Translate,
  locale: Locale,
): string | null {
  if (!score) return null;
  // The pillar the green band leaves unsaid comes first: a green 79 over a
  // red blood pressure must not read as plain green (`bandSetter`).
  if (score.bandSetterLine) return score.bandSetterLine;
  if (score.delta !== null && score.deltaReason === null) {
    const rounded = Math.round(score.delta);
    if (rounded === 0) return t("daily.today.deltaFlatShort");
    return t("daily.today.deltaShort", {
      delta: rounded > 0 ? `+${rounded}` : `\u2212${Math.abs(rounded)}`,
    });
  }
  const weeks = score.steadyWeeks ?? null;
  if (weeks !== null) {
    return t(
      score.steadyAtLeast
        ? pluralKey("daily.today.steadyAtLeastWeeks", weeks, locale)
        : pluralKey("daily.today.steadyWeeks", weeks, locale),
      { count: weeks },
    );
  }
  const basis = score.scoreBasis ?? null;
  if (basis && basis.tier !== "full") {
    return t("insights.healthScore.basis", {
      count: basis.domains,
      recommended: basis.recommended,
    });
  }
  return null;
}

const MORNING_ICON: Record<MorningTileId, LucideIcon> = {
  sleep: Moon,
  readiness: Gauge,
  recovery: BatteryCharging,
  medications: Pill,
  cycle: Droplets,
};

type MorningTileId = Exclude<ScoreTileView["id"], "health">;

/** The ring id each tile answers to in `DailyMorning.heroRings`. */
const RING_ID: Record<ScoreTileView["id"], string> = {
  health: "HEALTH_SCORE",
  sleep: "SLEEP_SCORE",
  readiness: "READINESS",
  recovery: "RECOVERY_SCORE",
  medications: "MED_COMPLIANCE",
  cycle: "CYCLE",
};

function morningTile(
  id: MorningTileId,
  tile: DailyMorningScore,
  label: string,
  fallbackShort: string,
): ScoreTileView {
  const fresh = tile.ring.fresh && tile.ring.score !== null;
  return {
    id,
    label,
    // The server's short name; a morning cached before it falls back to
    // the registry, which is where the server takes it from.
    shortLabel: tile.shortLabel ?? fallbackShort,
    icon: MORNING_ICON[id],
    href: tile.href,
    score: fresh ? tile.ring.score : null,
    band: fresh && tile.ring.band ? (tile.ring.band as ScoreBand) : undefined,
    stale: !fresh && tile.ring.asOfDay !== null,
    line: tile.line,
    ...(id === "medications" && tile.line ? { valueText: tile.line } : {}),
    ...(id === "cycle" && "cycle" in tile
      ? { valueText: String((tile as DailyMorningCycleScore).cycle.day) }
      : {}),
  };
}

/** The tiles to show, in order. Pure, so the order and the gaps are pinned. */
export function scoreTiles(
  digest: DailyDigest,
  morning: DailyMorning | null | undefined,
  t: Translate,
  locale: Locale,
): ScoreTileView[] {
  const score = digest.score;
  const tiles: ScoreTileView[] = [
    {
      id: "health",
      label: t("insights.healthScore.label"),
      shortLabel: score?.shortLabel ?? scoreShortLabel("HEALTH_SCORE", t),
      icon: HeartPulse,
      href: metricHref("health_score") ?? pageHref("insights"),
      score: score?.value ?? null,
      band: score ? ((score.numberBand ?? score.band) as ScoreBand) : undefined,
      stale: false,
      line: healthLine(score, t, locale),
    },
  ];
  // A morning cached before the scores existed reads as "no tiles".
  const scores = morning?.scores;
  const titles: Record<MorningTileId, [string, string]> = {
    sleep: [
      t("insights.derived.composite.SLEEP_SCORE.title"),
      scoreShortLabel("SLEEP_SCORE", t),
    ],
    readiness: [
      t("insights.derived.composite.READINESS.title"),
      scoreShortLabel("READINESS", t),
    ],
    recovery: [
      t("insights.derived.scores.recovery"),
      scoreShortLabel("RECOVERY_SCORE", t),
    ],
    medications: [t("dashboard.medications"), t("dashboard.medications")],
    cycle: [t("nav.cycle"), t("nav.cycle")],
  };
  for (const id of Object.keys(titles) as MorningTileId[]) {
    const tile = scores?.[id];
    if (tile) tiles.push(morningTile(id, tile, ...titles[id]));
  }
  // The rings the person chose, in their order, as the server resolved them;
  // a morning cached before the choice keeps the row it had.
  const shown = morning?.heroRings?.shown;
  const chosen = shown
    ? shown.flatMap((ring) => tiles.filter((x) => RING_ID[x.id] === ring))
    : tiles.filter(
        (x) => x.id === "health" || x.id === "sleep" || x.id === "readiness",
      );
  // No band word beside a ring: its colour and number say the band, and its
  // accessible name says it in words. A score without a value has no tile.
  return scoresWithValue(chosen);
}

/**
 * The grid span of one wide tile: the row is six strip columns. From four
 * rings on the row wraps: four as two by two, more three to a row.
 */
const WIDE_SPAN: Record<number, string> = {
  1: "col-span-6",
  2: "col-span-3",
  3: "col-span-2",
  4: "col-span-3",
};

/** The narrow tile's columns: one per ring up to three, then wrapping. */
const COMPACT_COLS: Record<number, string> = {
  1: "grid-cols-1",
  2: "grid-cols-2",
  3: "grid-cols-3",
  4: "grid-cols-2",
};

function wideSpan(count: number): string {
  return WIDE_SPAN[count] ?? "col-span-2";
}

function compactCols(count: number): string {
  return COMPACT_COLS[count] ?? "grid-cols-3";
}

function compactRing(tile: ScoreTileView) {
  return (
    <ScoreRing
      score={tile.score}
      band={tile.band ?? null}
      size="compact"
      flat
      emptyFace={tile.stale}
      valueText={tile.valueText}
      ariaLabel={
        tile.stale
          ? (tile.line ?? undefined)
          : tile.valueText
            ? `${tile.label}: ${tile.valueText}`
            : undefined
      }
    />
  );
}

export function TodayScores({
  digest,
  morning,
}: {
  digest: DailyDigest;
  morning: DailyMorning | null | undefined;
}) {
  const { t, locale } = useTranslations();
  const tiles = scoreTiles(digest, morning, t, locale);
  if (tiles.length === 0) return null;

  return (
    <section
      data-slot="today-scores"
      data-tile-count={tiles.length}
      aria-label={t("insights.scores.regionLabel")}
      className="@container"
    >
      {/* Wide: one tile per score on the strip's six columns. From 56rem:
          below it the name beside the ring is cut to its first letters (an
          iPad on its side, a foldable opened up). */}
      <div className="hidden gap-3 @min-[56rem]:grid @min-[56rem]:grid-cols-6">
        {tiles.map((tile) => (
          <div
            key={tile.id}
            data-slot="today-score-tile"
            data-score={tile.id}
            data-fresh={tile.score !== null ? "true" : "false"}
            className={cn("min-w-0", wideSpan(tiles.length))}
          >
            <ScoreRingTile
              size="wide"
              id={tile.id}
              href={tile.href}
              icon={tile.icon}
              label={tile.label}
              shortLabel={tile.shortLabel}
              score={tile.score}
              band={tile.band}
              stale={tile.stale}
              line={tile.line}
              valueText={tile.valueText}
            />
          </div>
        ))}
      </div>

      {/* Narrow: the three rings in one tile, named underneath. */}
      <TrendTile
        data-slot="today-scores-compact"
        className={cn(
          "grid gap-1 min-[22rem]:gap-3 md:p-4 @min-[56rem]:hidden",
          compactCols(tiles.length),
        )}
      >
        {tiles.map((tile) => (
          <RecordLink
            key={tile.id}
            href={tile.href}
            data-slot="today-score-compact"
            data-score={tile.id}
            className="flex min-w-0 flex-col items-center gap-2 rounded-lg text-center"
            linkClassName="focus-visible:ring-ring/50 focus-visible:ring-2 focus-visible:outline-none"
          >
            {compactRing(tile)}
            <span className="text-foreground text-sm leading-tight font-medium break-words hyphens-auto">
              {tile.shortLabel}
            </span>
          </RecordLink>
        ))}
      </TrendTile>
    </section>
  );
}

/** The row's footprint while the two reads are in flight. Decorative. */
export function TodayScoresSkeleton() {
  return (
    <div
      aria-hidden="true"
      data-slot="today-scores-skeleton"
      className="@container"
    >
      <div className="hidden gap-3 @min-[56rem]:grid @min-[56rem]:grid-cols-6">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="col-span-2 h-34 rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-34 rounded-xl @min-[56rem]:hidden" />
    </div>
  );
}

/** What the score row paints. */
export type TodaySlot =
  "off" | "block" | "skeleton" | "hero" | "error" | "none";

/**
 * Which face the score row shows, decided from the two reads.
 *
 * The full row needs BOTH reads. Until it has them it is a skeleton, in the
 * server render and the first client pass alike (`mounted` is false in
 * both), so the server's markup and the hydration render agree and the row
 * fills in one step. A digest without a morning (the morning read failed, or
 * an older service-worker cache) is `hero`: the Health score alone. A failed
 * digest is the error card. Pure, so the order of these cases is pinned
 * without a render.
 */
export function todaySlot(input: {
  visible: boolean;
  hasDigest: boolean;
  hasMorning: boolean;
  mounted: boolean;
  digestLoading: boolean;
  morningLoading: boolean;
  digestError: boolean;
}): TodaySlot {
  if (!input.visible) return "off";
  if (input.hasDigest && input.hasMorning) return "block";
  if (!input.mounted || input.digestLoading || input.morningLoading) {
    return "skeleton";
  }
  if (input.hasDigest) return "hero";
  if (input.digestError) return "error";
  return "none";
}
