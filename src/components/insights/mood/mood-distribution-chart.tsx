"use client";

import {
  Bar,
  BarChart,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { useTranslations } from "@/lib/i18n/context";
import { moodLabelKeyForScore } from "@/lib/mood/labels";
import { moodScaleColor } from "@/lib/mood/scale-color";

/**
 * v1.8.5 — mood distribution (share of days per level).
 *
 * One bar per discrete mood level 1..5, coloured by the same band map
 * as the heatmap + line chart. Counts are days (daily means rounded to
 * the nearest level) so multi-entry days never over-weight the
 * histogram — consistent with the rest of the surface's daily-mean
 * convention.
 */

export interface MoodDistributionRow {
  score: number;
  count: number;
}

// A whole score takes its step of the mood scale.
const BAR_COLOR_BY_SCORE: Record<number, string> = {
  1: moodScaleColor(1),
  2: moodScaleColor(2),
  3: moodScaleColor(3),
  4: moodScaleColor(4),
  5: moodScaleColor(5),
};

export function MoodDistributionChart({
  distribution,
}: {
  distribution: MoodDistributionRow[];
}) {
  const { t } = useTranslations();

  const data = distribution.map((row) => {
    const labelKey = moodLabelKeyForScore(row.score);
    return {
      score: row.score,
      count: row.count,
      label: labelKey ? t(labelKey) : String(row.score),
    };
  });

  return (
    // v1.15.14 — bounded compact height (was `aspect-[3/2] min-h-[180px]`,
    // which ballooned the card on a wide viewport). A fixed band keeps this a
    // tidy card rather than a dominant block, and matches the weekday sibling.
    <div className="h-[clamp(120px,26vh,150px)] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={data}
          margin={{ top: 8, right: 12, bottom: 8, left: 0 }}
        >
          <XAxis
            dataKey="label"
            // v1.15.14 — theme-aware axis text. `--dracula-fg` (near-white) is
            // not overridden in `:root.light` (Alucard white card) → white-on-
            // white. `--muted-foreground` is the token every other in-app chart
            // uses for axis ticks and is legible in both themes; dark mode is
            // unchanged. The mood-hue bar Cells route through semantic tokens
            // (see `BAR_COLOR_BY_SCORE`), AA-tuned per theme too.
            tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
            stroke="var(--muted-foreground)"
            interval={0}
          />
          <YAxis
            allowDecimals={false}
            // v1.15.14 — theme-aware axis text. `--dracula-fg` (near-white) is
            // not overridden in `:root.light` (Alucard white card) → white-on-
            // white. `--muted-foreground` is the token every other in-app chart
            // uses for axis ticks and is legible in both themes; dark mode is
            // unchanged. The mood-hue bar Cells route through semantic tokens
            // (see `BAR_COLOR_BY_SCORE`), AA-tuned per theme too.
            tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
            stroke="var(--muted-foreground)"
            width={28}
          />
          <Tooltip
            cursor={{ fill: "var(--secondary)", opacity: 0.4 }}
            contentStyle={{
              backgroundColor: "var(--card)",
              border: "1px solid var(--border)",
              borderRadius: "0.5rem",
              fontSize: "0.75rem",
            }}
            itemStyle={{ color: "var(--foreground)" }}
            labelStyle={{ color: "var(--foreground)" }}
            formatter={(value) =>
              [
                `${value ?? 0} ${t("insights.mood.distributionDaysUnit")}`,
                t("insights.mood.distributionTitle"),
              ] as [string, string]
            }
          />
          <Bar
            dataKey="count"
            radius={[3, 3, 0, 0]}
            // v1.8.5 — faint full-height track behind each bar so a
            // zero-count level still reads as a present "0" bucket rather
            // than a missing slot. The coloured bar paints over the track
            // for non-empty levels.
            background={{ fill: "var(--secondary)", opacity: 0.35, radius: 3 }}
            // v1.19.0 — bars paint at full saturation in their level colour;
            // the earlier muted tint read as a rendering glitch.
          >
            {data.map((row) => (
              <Cell
                key={row.score}
                fill={BAR_COLOR_BY_SCORE[row.score] ?? "var(--primary)"}
              />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
