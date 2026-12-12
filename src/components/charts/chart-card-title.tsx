import type { ComponentType } from "react";

import { TileHeader } from "@/components/insights/tile-header";

/**
 * The title of every chart card, so cards that sit in one column read at one
 * size. With an `icon` (a metric page) it is the canonical `TileHeader`; the
 * dashboard and the other icon-less mounts take the compact header, the size
 * the dashboard's other chart-row cards use. The compact title is an `<h2>`:
 * the card is a sibling of the other cards in its grid, which name themselves
 * at the second level, and one level lower skips a level under the page
 * `<h1>`.
 *
 * `HealthChart`, the mood chart and the compliance chart all title themselves
 * through here; `chart-card-title-guard.test.ts` holds every dashboard chart
 * card to it.
 */
export function ChartCardTitle({
  title,
  icon,
}: {
  title: string;
  icon?: ComponentType<{ className?: string }>;
}) {
  return icon ? (
    <TileHeader icon={icon} title={title} />
  ) : (
    <TileHeader size="sm" titleAs="h2" title={title} />
  );
}
