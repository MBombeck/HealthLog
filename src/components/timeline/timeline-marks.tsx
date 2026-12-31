"use client";

/**
 * The marks on a timeline lane: a bar for a period, a glyph for an event.
 * Each carries a hover title in the lane's words; placing them is
 * `timeline-geometry.ts`'s job, painting the lane around them the chart's.
 */
import type { useTranslations } from "@/lib/i18n/context";

import { useItemWords, type ItemWordsFn } from "./item-words";
import { formatAtPrecision } from "./timeline-dates";
import {
  estimateTextWidth,
  type PlacedLabel,
  type PlacedPoint,
  type PlacedSpan,
} from "./timeline-geometry";

/** How much wider than estimated a name can come out: "Common" is all m's. */
const WIDE_LETTERS = 1.25;

/**
 * Where a name is drawn from: its start, or the plot's edge `right` once it
 * might reach past it, so the edge never cuts its last letters.
 */
export function labelAnchor(
  { x, text }: Pick<PlacedLabel, "x" | "text">,
  right: number,
): { x: number; textAnchor?: "end" } {
  return x + estimateTextWidth(text) * WIDE_LETTERS > right
    ? { x: right, textAnchor: "end" }
    : { x };
}

/**
 * A bar's hover title: "Ramipril 5 mg: 12 Aug 2020 to 1 Jun 2021", or
 * "since 12 Aug 2020" while it runs on. A dose's piece of a medication's
 * bar names that dose and its own days.
 */
function spanTitle(
  span: PlacedSpan,
  intl: string,
  t: ReturnType<typeof useTranslations>["t"],
  words: ItemWordsFn,
): string {
  const { item, segment } = span;
  const { label, sub, tag } = words(item);
  const name = [label, segment ? segment.dose : sub, tag ? `(${tag})` : null]
    .filter(Boolean)
    .join(" ");
  const start = segment?.start ?? item.start;
  const end = segment ? segment.end : item.open ? null : item.end;
  const from = formatAtPrecision(start, item.precision, intl);
  const when =
    end === null
      ? t("timeline.selection.since", { date: from })
      : t("timeline.selection.range", {
          from,
          to: formatAtPrecision(end, item.precision, intl),
        });
  return `${name}: ${when}`;
}

export function SpanMark({
  span,
  color,
  x0,
  intl,
  t,
}: {
  span: PlacedSpan;
  color: string;
  x0: number;
  intl: string;
  t: ReturnType<typeof useTranslations>["t"];
}) {
  const { item, xStart, xEnd, y } = span;
  const words = useItemWords();
  const title = spanTitle(span, intl, t, words);
  if (span.pause) {
    return (
      <g data-kind="pause" data-item={item.id} data-row={span.row}>
        <title>{title}</title>
        <rect
          x={xStart}
          y={y - 4.5}
          width={xEnd - xStart}
          height={9}
          rx={2}
          fill="var(--card)"
          stroke={color}
          strokeDasharray="2 2"
        />
      </g>
    );
  }
  const thick = item.open ? 3 : 7;
  // Only a bar's first piece draws an unknown start, only its last an open
  // end; a bar that is not cut is both.
  const first = span.segment?.first ?? true;
  const last = span.segment?.last ?? true;
  return (
    <g
      data-kind={item.kind}
      data-item={item.id}
      data-dose={span.segment?.dose ?? undefined}
      data-row={span.row}
    >
      <title>{title}</title>
      {!item.startKnown && first && (
        <line
          x1={Math.max(x0, xStart - 28)}
          x2={xStart}
          y1={y}
          y2={y}
          stroke={color}
          strokeWidth={3}
          strokeDasharray="3 4"
          opacity={0.6}
        />
      )}
      <rect
        x={xStart}
        y={y - thick / 2}
        width={Math.max(xEnd - xStart, 4)}
        height={thick}
        rx={thick / 2}
        fill={color}
        opacity={item.open ? 0.75 : 0.9}
      />
      {item.open && last && (
        <path
          d={`M${xEnd + 1} ${y - 4} l6 4 l-6 4z`}
          fill={color}
          opacity={0.75}
        />
      )}
      {span.clippedLeft && item.startKnown && (
        <rect
          x={x0}
          y={y - 4}
          width={22}
          height={8}
          fill="url(#timeline-fade)"
        />
      )}
    </g>
  );
}

export function PointMark({
  point,
  color,
  intl,
}: {
  point: PlacedPoint;
  color: string;
  intl: string;
}) {
  const { x, y, item, shape } = point;
  const { label, sub, tag } = useItemWords()(item);
  const title = `${[label, sub, tag ? `(${tag})` : null].filter(Boolean).join(" ")}: ${formatAtPrecision(item.start, item.precision, intl)}`;
  let glyph: React.ReactNode;
  switch (shape) {
    case "diamond":
      glyph = (
        <rect
          x={x - 5}
          y={y - 5}
          width={10}
          height={10}
          transform={`rotate(45 ${x} ${y})`}
          fill="var(--card)"
          stroke={color}
          strokeWidth={1.6}
        />
      );
      break;
    case "square":
      glyph = (
        <rect
          x={x - 4.5}
          y={y - 4.5}
          width={9}
          height={9}
          rx={2}
          fill={color}
        />
      );
      break;
    case "tick":
      glyph = (
        <rect
          x={x - 1}
          y={y - 6}
          width={2}
          height={12}
          rx={1}
          fill={color}
          opacity={0.7}
        />
      );
      break;
    case "ring":
      glyph = (
        <circle
          cx={x}
          cy={y}
          r={3.5}
          fill="var(--card)"
          stroke={color}
          strokeWidth={1.6}
        />
      );
      break;
    case "doseMark":
      glyph = (
        <line
          x1={x}
          x2={x}
          y1={y - 6}
          y2={y + 6}
          stroke={color}
          strokeWidth={2}
        />
      );
      break;
    default:
      glyph = (
        <circle
          cx={x}
          cy={y}
          r={4}
          fill={color}
          stroke="var(--card)"
          strokeWidth={1.5}
        />
      );
  }
  return (
    <g data-kind={item.kind} data-item={item.id} data-row={point.row}>
      <title>{title}</title>
      {glyph}
    </g>
  );
}
