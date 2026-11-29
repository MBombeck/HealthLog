"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";
import { useCountUp } from "@/hooks/use-count-up";
import { prefersReducedMotion } from "@/lib/charts/reduced-motion";
import {
  bandForScore,
  bandWordKey,
  clampScore,
  type ScoreBand,
} from "./band-tokens";
import { ringColor } from "./ring-color";

/**
 * v1.14.0 — the composite-score dial: a hand-rolled SVG arc gauge, 0 KB
 * runtime, no animation library. A score dial is a fixed-geometry gauge, not a
 * data chart, so SVG gives exact control over a thin round-cap arc, a
 * segmented same-hue track, a near-flat single-hue arc, and a faint "vs your
 * baseline" ghost arc.
 *
 * v1.18.7 — CALM by default. The earlier dial wore a token-tinted bloom, a
 * conic specular sheen, and a breathing pulse on the green ring; against the
 * flat 2-D Recharts charts that read as a glowing 3-D gauge. All three are
 * gone everywhere — the ring now paints a plain stroke in a muted single hue,
 * as quiet as a chart series. The only motion left is a subtle spring fill on
 * first reveal + a count-up, both gated on `prefers-reduced-motion`.
 *
 * Motion (CSS-first, gated on `prefers-reduced-motion`):
 *   • the arc sweeps from empty on mount via a `linear()` SPRING that
 *     overshoots ~6% then settles (`--ring-spring`); the spring is swapped for
 *     a plain ease-out above score 94 so a high arc never wraps past full;
 *   • `delayMs` staggers the sweep + the count-up so the strip reveals
 *     left-to-right and each number trails its arc;
 *   • the quiet tile rise lives in `globals.css`, gated on the strip's
 *     `data-revealed` flag (set once per session) so a background refetch
 *     never re-triggers it.
 *
 * The arc/track/ghost are real SVG JSX (`<linearGradient>` is NOT
 * `dangerouslySetInnerHTML`). The `<svg>` is rotated -90° so the arc starts at
 * 12 o'clock and sweeps clockwise without per-point trig. The centred number
 * is real DOM text so a long label never clips under the viewBox.
 *
 * `score === null` renders the provisional/empty state. a11y: `role="img"` +
 * an aria-label restating number + band, so the ring is never colour-only;
 * the band rides `data-band`, and the arc's colour is the band (`ring-color.ts`).
 */

// The SVG is a fixed 0 0 100 100 viewBox; CSS scales it to `dims.px`.
const VIEW = 100;
const STROKE = 9; // ~9% of size → Apple-class thinness.
const R = (VIEW - STROKE) / 2; // radius so the stroke sits inside the box.
const C = 2 * Math.PI * R; // circumference for the dash math.
const CX = VIEW / 2;
// Above this score the spring overshoot (~6% of the swept distance) would push
// the arc past a full circle and wrap — use a non-overshoot ease-out instead.
const SPRING_SAFE_MAX = 94;

const SIZE: Record<
  NonNullable<ScoreRingProps["size"]>,
  {
    /** Fixed edge length; null when `boxClass` sizes the ring per breakpoint. */
    px: number | null;
    boxClass?: string;
    numberClass: string;
    labelClass: string;
  }
> = {
  sm: { px: 120, numberClass: "text-3xl", labelClass: "text-2xs" },
  md: { px: 168, numberClass: "text-5xl", labelClass: "text-xs" },
  lg: { px: 232, numberClass: "text-7xl", labelClass: "text-sm" },
  // The dashboard hero: a compact 80 px dial beside the lead on a phone, the
  // `md` dial from the md breakpoint up. Below md the label is left out (the
  // number alone is legible at this size; the ring's aria-label and the
  // surrounding link still name it), so the centre never crowds.
  responsive: {
    px: null,
    boxClass: "size-20 md:size-42",
    numberClass: "text-2xl md:text-5xl",
    labelClass: "hidden text-xs md:block",
  },
  // The dashboard's score tiles: 104 px in the wide tile (one tile column of
  // the strip below), 88 px three to a row in the phone's single tile.
  dashboard: { px: 104, numberClass: "text-3xl", labelClass: "text-xs" },
  compact: { px: 88, numberClass: "text-2xl", labelClass: "text-xs" },
  // An Insights row of five or six compact tiles at 1440.
  row: { px: 80, numberClass: "text-2xl", labelClass: "text-xs" },
  // A score page's head: the small dial beside the day's two lines.
  detail: { px: 64, numberClass: "text-xl", labelClass: "hidden" },
  // The Insights score tiles: 80 px beside the tile's text on a phone, the
  // `sm` 120 px dial from the md breakpoint up.
  tile: {
    px: null,
    boxClass: "size-20 md:size-30",
    numberClass: "text-2xl md:text-3xl",
    labelClass: "hidden text-2xs md:block",
  },
};

export interface ScoreRingProps {
  /** The 0..100 score, or `null` for the provisional/empty state. */
  score: number | null;
  /**
   * The score's band. Omitted: derived from the score via the thresholds.
   * `null`: the score carries no band (a device's own value, Rest mode), and
   * the arc is drawn in the neutral ink.
   */
  band?: ScoreBand | null;
  /**
   * The score measures a load (stress, strain): lower is better. The band
   * then reads on `100 - score`, as the server bands it, and its word is
   * low / moderate / high instead of good / fair / low, so a stress of 80 is
   * announced as high, never as good.
   */
  load?: boolean;
  /** Short label rendered under the number (e.g. "Readiness", "/100"). */
  label?: string;
  /**
   * Render size. `sm` in a grid tile, `md`/`lg` on the anatomy view,
   * `responsive` on the dashboard hero (compact on a phone, `md` above).
   */
  size?:
    | "sm"
    | "md"
    | "lg"
    | "responsive"
    | "tile"
    | "dashboard"
    | "compact"
    | "row"
    | "detail";
  /** Disable the sweep + count-up (e.g. when already revealed this session). */
  animate?: boolean;
  /**
   * Stagger offset (ms): delays the arc sweep + the count-up start so a row of
   * rings reveals left-to-right and each number trails its own arc.
   */
  delayMs?: number;
  /**
   * v1.18.7 — the bloom / sheen / pulse are gone for every ring, so the only
   * thing `flat` still does is drop the spring-fill sweep + the count-up: the
   * dashboard-hero ring paints its final value at once, with no entrance
   * motion. The /insights strip + anatomy view keep the subtle sweep.
   */
  flat?: boolean;
  /**
   * Optional "your normal" reference (0..100). When set + finite, a faint
   * thinner ghost arc renders under the live arc so the user sees today vs
   * their baseline at a glance. Omit (null) when no trailing series exists.
   */
  baseline?: number | null;
  /**
   * With `score === null`: the stale face, for a score that exists but is not
   * about today (a readiness resting on yesterday's values). A solid
   * `--score-track` ring, no number, a centred "—" (U+2014, the placeholder
   * both clients share) and the label "not from today", as the native app
   * draws it. No "not enough data" caption, which would say something
   * untrue; the caller's line says when the last value was.
   */
  emptyFace?: boolean;
  /**
   * Retained for API compatibility. The premium redesign drops the old
   * white-arc-on-dark-slab treatment in favour of the per-metric `hue`
   * gradient, so this no longer changes the paint; kept so existing call sites
   * + tests don't break.
   */
  variant?: "band" | "onGradient";
  /**
   * v1.27.x — optional centre-text override for rings whose number is a
   * tally rather than a score (the hero dose ring's "1/3"). The arc still
   * sweeps on `score` (the 0..100 progress); only the displayed text
   * changes, and the count-up is skipped. Pair with `ariaLabel` — the
   * default announcement reads score + band, which is wrong for a tally.
   */
  valueText?: string;
  /** Optional aria-label override (see `valueText`). */
  ariaLabel?: string;
  /**
   * Said after the ring's accessible name, never painted: a number carried
   * over from an earlier day ("Values from Nov 28").
   */
  ariaNote?: string;
  className?: string;
}

export function ScoreRing({
  score,
  band,
  load = false,
  label,
  size = "md",
  animate = true,
  delayMs = 0,
  baseline,
  emptyFace = false,
  flat = false,
  valueText,
  ariaLabel: ariaLabelOverride,
  ariaNote,
  className,
}: ScoreRingProps) {
  const { t } = useTranslations();
  const dims = SIZE[size];

  const hasScore = score != null && Number.isFinite(score);
  const stale = emptyFace && !hasScore;
  const clamped = hasScore ? clampScore(score) : 0;
  const resolvedBand: ScoreBand =
    band ?? bandForScore(load ? 100 - clamped : clamped);
  // The arc's colour is the band, and only the band (concept B): which score
  // a ring shows is said by its icon, name and place, never by a hue.
  const arcColor = ringColor(band === null ? null : resolvedBand);

  const reduced = prefersReducedMotion();
  // `flat` forces the calm static treatment regardless of the `animate` prop:
  // no sweep, no count-up, no pulse, no sheen, no bloom.
  const shouldAnimate = animate && hasScore && !reduced && !flat;
  const dash = (clamped / 100) * C;

  const hasBaseline = baseline != null && Number.isFinite(baseline) && hasScore;
  const baselineDash = hasBaseline ? (clampScore(baseline) / 100) * C : 0;

  // Arc starts empty (offset C) and sweeps to its fill on the next frame after
  // mount, so the spring transition actually plays on first paint (transitions
  // don't run on the initial commit). With motion off, it paints final at once.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!shouldAnimate) return;
    const raf = requestAnimationFrame(() => setArmed(true));
    return () => cancelAnimationFrame(raf);
  }, [shouldAnimate]);
  const filled = !shouldAnimate || armed;

  const easing =
    clamped > SPRING_SAFE_MAX ? "var(--ring-ease)" : "var(--ring-spring)";

  const displayed = useCountUp(clamped, {
    enabled: shouldAnimate,
    durationMs: 1000,
    startDelayMs: delayMs + 180,
  });
  const displayedRounded = Math.round(displayed);

  // A stale ring is named "not from today" first; a caller's override (when
  // the last value was) follows it, so the date is still said, only not on
  // the tile.
  const baseLabel = stale
    ? [t("insights.derived.scoreRing.notToday"), ariaLabelOverride]
        .filter(Boolean)
        .join(". ")
    : (ariaLabelOverride ??
      (hasScore && band === null
        ? String(Math.round(clamped))
        : hasScore
          ? t("insights.derived.scoreRing.aria", {
              score: Math.round(clamped),
              band: t(bandWordKey(resolvedBand, load)),
            })
          : t("insights.derived.scoreRing.ariaProvisional")));
  const ariaLabel =
    ariaNote && !stale ? `${baseLabel}. ${ariaNote}` : baseLabel;

  return (
    <div
      data-slot="score-ring"
      data-band={hasScore && band !== null ? resolvedBand : "none"}
      data-provisional={hasScore ? undefined : "true"}
      data-stale={stale ? "true" : undefined}
      role="img"
      aria-label={ariaLabel}
      className={cn("relative shrink-0", dims.boxClass, className)}
      style={
        dims.px === null
          ? undefined
          : ({
              width: dims.px,
              height: dims.px,
            } as React.CSSProperties)
      }
    >
      {/* The -90° rotation starts the arc at 12 o'clock so it sweeps clockwise
          without per-point trig. The arc now carries no bloom, so the SVG needs
          no `overflow-visible`. */}
      <svg
        viewBox={`0 0 ${VIEW} ${VIEW}`}
        className="h-full w-full -rotate-90"
        aria-hidden="true"
      >
        {stale ? (
          // The stale face: one solid neutral track, never the tick track,
          // so a score that is not about today reads as empty, not as zero.
          <circle
            data-slot="score-ring-track"
            cx={CX}
            cy={CX}
            r={R}
            fill="none"
            stroke="var(--score-track)"
            strokeWidth={STROKE}
          />
        ) : (
          // Segmented neutral tick track — reads as an instrument, not a bar.
          <circle
            data-slot="score-ring-track"
            cx={CX}
            cy={CX}
            r={R}
            fill="none"
            stroke="var(--score-track)"
            strokeWidth={STROKE}
            strokeDasharray="0.5 4.2"
          />
        )}
        {/* "vs your baseline" ghost arc — thinner, faint, under the live arc. */}
        {hasBaseline ? (
          <circle
            cx={CX}
            cy={CX}
            r={R}
            fill="none"
            stroke={arcColor}
            strokeOpacity={0.3}
            strokeWidth={STROKE * 0.42}
            strokeLinecap="round"
            strokeDasharray={C}
            style={{
              strokeDashoffset: filled ? C - baselineDash : C,
              transition: shouldAnimate
                ? `stroke-dashoffset 420ms var(--ring-ease) ${delayMs}ms`
                : undefined,
            }}
          />
        ) : null}
        {/* The progress arc — muted single hue, round cap, subtle spring sweep.
            No bloom / pulse: `.wellness-ring-arc` is a plain flat stroke. */}
        <circle
          className="wellness-ring-arc"
          data-slot="score-ring-arc"
          cx={CX}
          cy={CX}
          r={R}
          fill="none"
          stroke={arcColor}
          strokeWidth={STROKE}
          strokeLinecap="round"
          strokeDasharray={C}
          style={{
            strokeDashoffset: filled ? C - dash : C,
            transition: shouldAnimate
              ? `stroke-dashoffset 1150ms ${easing} ${delayMs}ms`
              : undefined,
          }}
        />
      </svg>
      {/* Centred number as real DOM text — design tokens + tabular-nums. */}
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <span
          className={cn(
            "font-semibold tracking-tight tabular-nums",
            dims.numberClass,
            hasScore ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {hasScore ? (valueText ?? displayedRounded) : "—"}
        </span>
        {label && !stale ? (
          <span className={cn("text-muted-foreground", dims.labelClass)}>
            {label}
          </span>
        ) : null}
      </div>
      {!hasScore && !stale && (
        <span
          data-slot="score-ring-provisional"
          className="text-muted-foreground text-2xs absolute inset-x-0 bottom-0 line-clamp-1 px-1 text-center leading-tight"
        >
          {t("insights.derived.scoreRing.provisionalCaption")}
        </span>
      )}
    </div>
  );
}
