"use client";

import { Fragment } from "react";

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useFormatters, useTranslations } from "@/lib/i18n/context";

/**
 * A horizontal range bar with green/yellow/red zones showing where
 * the current value falls relative to a target range. A tap on the marker
 * dot shows the current value + the target range + a delta sentence (e.g.
 * "6 mmHg above target band").
 *
 * Behaviour is unchanged from the v1.4.22 inline version; only the
 * file boundary moves.
 */
export interface RangeBarProps {
  value: number;
  min: number;
  max: number;
  unit: string;
  orangeMin?: number;
  /** Below `min` and unremarkable from here on: no warning tone. */
  unremarkableMin?: number;
  orangeMax?: number;
  compact?: boolean;
  tone?: "target" | "lab";
  minLabel?: string | null;
  maxLabel?: string | null;
  /** What `value` is, when it is not the current reading ("30-day average"). */
  valueLabel?: string;
  /**
   * How a value or bound is printed. Defaults to the reader's locale number
   * format; a surface with its own precision rule (lab values trim to two
   * decimals) passes it here so the bar and the row beside it agree.
   */
  formatValue?: (value: number) => string;
}

/**
 * How far from either end the value marker is allowed to sit, in percent.
 *
 * Module scope rather than the render body so the test can assert against the
 * same number the component clamps with, instead of a copy that can drift.
 */
export const EDGE_PADDING_PERCENT = 4;

/**
 * The bar can sit in a list row that is itself a link: a tap on the marker
 * or its popover opens the popover, not the row.
 */
function keepTapInside(event: React.MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
}

/** The marker's token: a lab value is informed about, a target is graded. */
function markerTone(at: {
  isLab: boolean;
  inGreen: boolean;
  inYellow: boolean;
  low: boolean;
}): string {
  if (at.inGreen) return "var(--success)";
  if (at.isLab) return at.low ? "var(--info)" : "var(--warning)";
  return at.inYellow ? "var(--warning)" : "var(--destructive)";
}

/**
 * Where the left amber zone ends: at the band, or short of it where the
 * stretch below the band is unremarkable.
 */
function leftAmberEnd(bar: {
  greenStart: number;
  amberStart: number;
  unremarkable: number | undefined;
  percentOf: (value: number) => number;
}): number {
  return bar.unremarkable === undefined
    ? bar.greenStart
    : Math.max(bar.amberStart, bar.percentOf(bar.unremarkable));
}

/**
 * Below the band and unremarkable: a pale in-band tone, opaque so the alarm
 * tint of the track does not show through.
 */
function UnremarkableZone({ from, to }: { from: number; to: number }) {
  if (to <= from) return null;
  return (
    <div
      data-slot="range-bar-unremarkable"
      className="absolute top-0 h-full bg-[color-mix(in_oklab,var(--success)_10%,var(--muted))]"
      style={{ left: `${from}%`, width: `${to - from}%` }}
    />
  );
}

export function RangeBar({
  value,
  min,
  max,
  unit,
  orangeMin,
  orangeMax,
  unremarkableMin,
  compact = false,
  tone = "target",
  minLabel,
  maxLabel,
  valueLabel,
  formatValue,
}: RangeBarProps) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  // Every printed number goes through the locale formatter: a German reader
  // sees "61,3 kg", not "61.3 kg".
  const show = formatValue ?? ((v: number) => fmt.number(v));
  const isLab = tone === "lab";

  const span = max - min;
  const defaultOrangeWidth = span * (isLab ? 0.12 : 0.3);
  const computedOrangeMin = min - defaultOrangeWidth;
  const computedOrangeMax = max + defaultOrangeWidth;
  const effectiveOrangeMin =
    orangeMin != null ? Math.min(orangeMin, min) : computedOrangeMin;
  const effectiveOrangeMax =
    orangeMax != null ? Math.max(orangeMax, max) : computedOrangeMax;

  // Keep zero-width ranges from producing invalid percentages. The lab
  // adapter currently avoids this by adding a synthetic bound when needed.
  const orangeSpan = Math.max(
    isLab ? Number.EPSILON : 1,
    effectiveOrangeMax - effectiveOrangeMin,
  );
  const sidePadding = Math.max(
    isLab ? Number.EPSILON : 1,
    orangeSpan * (isLab ? 0.06 : 0.18),
  );
  const baseVisualMin = effectiveOrangeMin - sidePadding;
  const baseVisualMax = effectiveOrangeMax + sidePadding;
  // Lab values can sit far outside a narrow reference window (for example
  // vitamin D at 6.8 against a minimum of 30). Expand the visible scale to
  // include the actual value instead of pinning its marker to the edge.
  const baseVisualSpan = Math.max(
    baseVisualMax - baseVisualMin,
    Number.EPSILON,
  );
  const outlierPadding = Math.max(baseVisualSpan * 0.06, Number.EPSILON);
  const visualMin = isLab
    ? Math.min(baseVisualMin, value - outlierPadding)
    : baseVisualMin;
  const visualMax = isLab
    ? Math.max(baseVisualMax, value + outlierPadding)
    : baseVisualMax;
  const visualSpan = visualMax - visualMin;
  const percentOf = (v: number) => ((v - visualMin) / visualSpan) * 100;
  const clampedValue = Math.max(visualMin, Math.min(visualMax, value));
  const rawPosition = percentOf(clampedValue);
  const position = Math.max(
    EDGE_PADDING_PERCENT,
    Math.min(100 - EDGE_PADDING_PERCENT, rawPosition),
  );

  // Zone boundaries (percent of visual bar)
  const greenStart = Math.max(0, percentOf(min));
  const greenEnd = Math.min(100, percentOf(max));
  const yellowLeftStart = Math.max(0, percentOf(effectiveOrangeMin));
  const yellowLeftEnd = leftAmberEnd({
    greenStart,
    amberStart: yellowLeftStart,
    unremarkable: unremarkableMin,
    percentOf,
  });
  const yellowRightEnd = Math.min(100, percentOf(effectiveOrangeMax));

  const unremarkable =
    unremarkableMin !== undefined && value >= unremarkableMin && value < min;
  const inGreen = unremarkable || (value >= min && value <= max);
  const inYellow =
    !inGreen && value >= effectiveOrangeMin && value <= effectiveOrangeMax;

  const markerColor = markerTone({
    isLab,
    inGreen,
    inYellow,
    low: value < min,
  });

  const distance = (delta: number) => ({ delta: fmt.number(delta, 1), unit });
  const deltaText = unremarkable
    ? t("targets.status.normal")
    : value < min
      ? t("targets.belowTarget", distance(min - value))
      : value > max
        ? t("targets.aboveTarget", distance(value - max))
        : t("targets.inTarget");

  const valueText = valueLabel
    ? `${valueLabel} ${show(value)}\u00a0${unit}`
    : t("targets.currentValue", { value: show(value), unit });
  // The same three strings the popover shows, as the marker's name.
  const markerAriaLabel = [
    valueText,
    t("targets.targetRangeValue", { min: show(min), max: show(max), unit }),
    deltaText,
  ].join(". ");

  return (
    <div
      className={compact ? "space-y-0.5" : "space-y-1.5"}
      data-slot="target-range-bar"
    >
      <div
        className={`bg-muted/50 relative w-full overflow-hidden rounded-full ${
          compact ? "h-2" : "h-3"
        }`}
      >
        {/* The track: muted for a lab range, alarm-tinted for a target. */}
        <div
          className={`absolute inset-0 rounded-full ${
            isLab ? "bg-muted/70" : "bg-destructive/10"
          }`}
        />
        {/* Side zones use the lab's calm information palette or the target
            range's caution palette. */}
        <div
          className={`absolute top-0 h-full ${
            isLab ? "bg-info/35" : "bg-warning/15"
          }`}
          style={{
            left: isLab ? "0%" : `${yellowLeftStart}%`,
            width: isLab
              ? `${greenStart}%`
              : `${yellowLeftEnd - yellowLeftStart}%`,
          }}
        />
        <div
          className={`absolute top-0 h-full ${
            isLab ? "bg-warning/35" : "bg-warning/15"
          }`}
          style={{
            left: `${greenEnd}%`,
            width: isLab
              ? `${100 - greenEnd}%`
              : `${yellowRightEnd - greenEnd}%`,
          }}
        />
        <UnremarkableZone from={yellowLeftEnd} to={greenStart} />
        {/* In-band zone — `--success` remains the shared positive signal. */}
        <div
          className={`absolute top-0 h-full ${
            isLab ? "bg-success/35" : "bg-success/20"
          }`}
          style={{
            left: `${greenStart}%`,
            width: `${greenEnd - greenStart}%`,
          }}
        />
        {/* Current value marker; a tap shows its numbers. */}
        <span className="contents" onClick={keepTapInside}>
          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={markerAriaLabel}
                className={`focus-visible:ring-ring absolute top-1/2 -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full shadow-sm focus-visible:ring-2 focus-visible:outline-none ${
                  compact ? "h-5 w-1 border" : "h-5 w-5 border-2"
                }`}
                style={{
                  left: `${position}%`,
                  backgroundColor: markerColor,
                  borderColor: markerColor,
                }}
              />
            </PopoverTrigger>
            <PopoverContent>
              <p className="text-xs font-medium">{valueText}</p>
              <p className="text-xs">
                {t("targets.targetRangeValue", {
                  min: show(min),
                  max: show(max),
                  unit,
                })}
              </p>
              <p className="text-xs font-medium">{deltaText}</p>
            </PopoverContent>
          </Popover>
        </span>
      </div>
      <RangeLabels
        compact={compact}
        labels={[
          {
            at: greenStart,
            text:
              minLabel === null ? null : (minLabel ?? `${show(min)} ${unit}`),
          },
          {
            at: greenEnd,
            text:
              maxLabel === null ? null : (maxLabel ?? `${show(max)} ${unit}`),
          },
        ]}
      />
    </div>
  );
}

/**
 * The bounds under the bar. Each label stands centred under its bound, moves
 * aside when the band is too narrow for both, and stops at the bar's ends.
 *
 * The spacers around the labels do it without measuring: each starts at the
 * distance between its two bounds and gives up half of every label beside it
 * (the text length stands in for the width). A spacer that has nothing left
 * to give stops there, and the others give the rest. A label takes at most
 * its half of the row and wraps in it, so the two always fit.
 */
function RangeLabels({
  labels,
  compact,
}: {
  labels: { at: number; text: string | null }[];
  compact: boolean;
}) {
  const shown = labels.filter(
    (label): label is { at: number; text: string } => label.text !== null,
  );
  const spacer = (index: number) => {
    const before = shown[index - 1];
    const after = shown[index];
    const basis = Math.max(0.01, (after?.at ?? 100) - (before?.at ?? 0));
    const give = (before?.text.length ?? 0) + (after?.text.length ?? 0);
    const shrink = (give * 100) / basis;
    return (
      <span
        className={before && after ? "min-w-2" : "min-w-0"}
        style={{ flex: `0 ${shrink} ${basis}%` }}
      />
    );
  };
  return (
    <div
      data-slot="range-bar-labels"
      className={`text-muted-foreground flex text-center ${
        compact ? "text-2xs -mb-1" : "text-xs"
      }`}
    >
      {shown.map((label, index) => (
        <Fragment key={index}>
          {spacer(index)}
          <span
            className={`flex-none wrap-anywhere ${
              shown.length > 1 ? "max-w-[calc(50%-0.25rem)]" : "max-w-full"
            }`}
          >
            {label.text}
          </span>
        </Fragment>
      ))}
      {spacer(shown.length)}
    </div>
  );
}
