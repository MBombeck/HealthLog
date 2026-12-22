/**
 * The tiles a dashboard snapshot serves, from the reads it already holds:
 * the summaries slice with the nutrient tiles folded in and the switched-off
 * modules' types dropped, the layout gated the same way, and the default set
 * (`withDefaultTiles`) on top. One rule for two callers: the snapshot
 * builder, and a layout save that has to know which set the client was
 * shown (`deliveredDefaultTiles`).
 */
import type { DataSummary } from "@/lib/analytics/trends";
import { buildMoodDailySeries } from "@/lib/analytics/mood-series";
import {
  readSummariesSlice,
  type SummariesSlice,
} from "@/lib/analytics/summaries-slice";
import type { DashboardLayout } from "@/lib/dashboard-layout";
import { prisma } from "@/lib/db";
import { resolveModuleMap, type ModuleKey } from "@/lib/modules/gate";
import { resolveUserTimezone } from "@/lib/tz/resolver";

import { withDefaultTiles } from "./default-tiles";
import {
  buildNutrientTileBlocks,
  foldNutrientTiles,
  type NutrientTileBlocks,
} from "./nutrient-tiles";
import type { TileCapableWidgetId } from "./tile-widgets";
import {
  gateSummariesByModules,
  hideModuleWidgets,
  unavailableWidgetIds,
} from "./widget-modules";

/**
 * The layout the snapshot publishes: widgets of a switched-off module, and
 * widgets that cannot paint for this account, forced invisible. Same rule the
 * Settings screen hides their toggles with, so the dashboard and the switches
 * never disagree. The stored layout is untouched.
 */
function gateLayoutByModules(
  layout: DashboardLayout,
  modules: Record<ModuleKey, boolean>,
  summaries: Record<string, DataSummary>,
): DashboardLayout {
  const unavailable = new Set(
    unavailableWidgetIds(modules, {
      hasSdnn: (summaries.HEART_RATE_VARIABILITY?.count ?? 0) > 0,
      hasRmssd: (summaries.HRV_RMSSD?.count ?? 0) > 0,
    }),
  );
  return hideModuleWidgets(layout, modules, unavailable);
}

export function servedTiles(
  stored: DashboardLayout,
  input: {
    slice: Pick<SummariesSlice, "summaries" | "lastSeenByType">;
    nutrientTiles: NutrientTileBlocks;
    /** Every mood day; dropped here when the mood module is off. */
    moodEntries: ReadonlyArray<{ date: string }>;
    modules: Record<ModuleKey, boolean>;
    now: Date;
  },
) {
  const { summaries, lastSeenByType } = foldNutrientTiles(
    input.slice,
    input.nutrientTiles,
    input.now.getTime(),
  );
  const slim = gateSummariesByModules(summaries, lastSeenByType, input.modules);
  const { layout, defaultTiles } = withDefaultTiles(
    stored,
    gateLayoutByModules(stored, input.modules, slim.summaries),
    {
      lastSeenByType: slim.lastSeenByType,
      moodEntries: input.modules.mood === false ? [] : input.moodEntries,
      now: input.now,
    },
  );
  return { slim, layout, defaultTiles };
}

/**
 * The default set a snapshot built now serves the account, null once the
 * owner chose. Read on a save only when the request is ambiguous, so it
 * costs nothing on the common path.
 */
export async function deliveredDefaultTiles(
  userId: string,
  stored: DashboardLayout,
  now: Date = new Date(),
): Promise<TileCapableWidgetId[] | null> {
  const [slice, nutrientTiles, mood, modules] = await Promise.all([
    readSummariesSlice(userId),
    resolveUserTimezone(userId).then((timeZone) =>
      buildNutrientTileBlocks(prisma, { id: userId }, timeZone),
    ),
    buildMoodDailySeries(userId, prisma),
    resolveModuleMap(userId),
  ]);
  return servedTiles(stored, {
    slice,
    nutrientTiles,
    moodEntries: mood.entries,
    modules,
    now,
  }).defaultTiles;
}
