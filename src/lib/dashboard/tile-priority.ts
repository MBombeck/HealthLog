/**
 * The order of the dashboard's tiles, and what a tile has to say.
 *
 * Since 1.51 the person's switches and saved order decide alone: every
 * switched-on tile in its saved order, on the web and in the apps alike.
 * Nothing moves a tile up on its own. `TileAttention` still feeds the
 * comparison line under a ranged tile (`tile-comparison.ts`).
 *
 * Pure and shared: the snapshot builder publishes the result as
 * `tiles.order` for the native client, and the web dashboard shows the strip
 * in that order.
 */
import { tileOn, type DashboardLayout } from "@/lib/dashboard-layout";

/**
 * Why a tile has something to say, strongest first:
 *
 * - `range`: the latest reading lies outside the person's target band (their
 *   own target where they set one, the profile default otherwise);
 * - `change`: the past week moved clearly (a fit of at least 0.7 that adds up
 *   to 5 % of the monthly mean or more);
 * - `today`: a reading arrived on the person's local today.
 */
export const TILE_ATTENTION_REASONS = ["range", "change", "today"] as const;
export type TileAttention = (typeof TILE_ATTENTION_REASONS)[number];

/** Tile widget id to the strongest reason it has something to say. */
export type TileAttentionMap = Partial<Record<string, TileAttention>>;

/** Every widget id whose tile is switched on, in saved order. */
export function orderStripWidgets(
  layout: Pick<DashboardLayout, "widgets">,
): string[] {
  return layout.widgets
    .filter(tileOn)
    .sort((a, b) => a.order - b.order)
    .map((w) => w.id);
}
