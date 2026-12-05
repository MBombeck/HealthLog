import type { CSSProperties } from "react";

import { cn } from "@/lib/utils";

/**
 * A chart's legend where the entries are plain: a dot in the entry's
 * colour, its name in the foreground colour, under the plot. The name is
 * never coloured; the dot carries the colour and the word carries the
 * meaning. `HealthChart` draws its own legend (`health-chart/chart-legend`)
 * in the same shape, with line swatches and the context marks.
 */
export interface ChartDotLegendItem {
  label: string;
  color: string;
}

export function ChartDotLegend({
  items,
  className,
  style,
}: {
  items: readonly ChartDotLegendItem[];
  className?: string;
  style?: CSSProperties;
}) {
  if (items.length === 0) return null;
  return (
    <ul
      data-slot="chart-legend"
      className={cn(
        "mt-3 flex flex-wrap items-center gap-x-4 gap-y-1",
        className,
      )}
      style={style}
    >
      {items.map((item) => (
        <li
          key={item.label}
          data-slot="chart-legend-series"
          className="text-foreground inline-flex h-6 items-center gap-1.5 text-xs"
        >
          <span
            aria-hidden="true"
            className="size-2 shrink-0 rounded-full"
            style={{ background: item.color }}
          />
          {item.label}
        </li>
      ))}
    </ul>
  );
}
