/**
 * The layout a dashboard-layout save stores: what the client sent, with
 * every omitted client-owned field carried forward from the stored layout
 * instead of clamped to a default, a widget's pin included, and its tile
 * flags settled against the default set (`settleTileChoice`).
 *
 * The disposition map is exhaustive over `DashboardLayout`, so adding a
 * field requires an explicit merge decision. One stored-layout read covers
 * every fallback. The read is skipped only when the client supplied every
 * preserved field and every supplied chart preference has every field in
 * `PRESERVED_CHART_FIELDS`.
 */
import { prisma } from "@/lib/db";
import {
  layoutNeedsPreserveRead,
  mergePreservedLayoutFields,
  resolveDashboardLayout,
  serializeDashboardLayout,
  type DashboardLayout,
} from "@/lib/dashboard-layout";
import { CHART_OVERLAY_KEYS } from "@/lib/dashboard/chart-overlay-prefs";
import { settleTileChoice } from "@/lib/dashboard/default-tiles";
import { deliveredDefaultTiles } from "@/lib/dashboard/served-tiles";
import {
  ASK_ONLY_CATEGORIES,
  HERO_ITEM_KINDS,
  type HeroItemKind,
} from "@/lib/daily/priority-item";

/**
 * The request header a native client names the ask-only categories it knows
 * in (`feature_offer`, comma-separated).
 */
export const HERO_ITEM_KINDS_HEADER = "x-healthlog-hero-item-kinds";

/**
 * The `enabledHeroItemKinds` entries a save may not change: on a Bearer
 * write, every ask-only category the client did not name in
 * {@link HERO_ITEM_KINDS_HEADER}. App builds before 1.1 write back only the
 * rail kinds they know, so a list without `feature_offer` from them says
 * nothing about the switch; its stored state stays. The web (cookie) always
 * knows every kind, and a client that declares the category owns it.
 */
export function heldHeroItemKinds(
  authMethod: "cookie" | "bearer",
  declared: string | null,
): HeroItemKind[] {
  if (authMethod === "cookie") return [];
  const named = new Set(
    (declared ?? "").split(",").map((entry) => entry.trim()),
  );
  return ASK_ONLY_CATEGORIES.filter((kind) => !named.has(kind));
}

/**
 * The per-chart fields a client may leave out of a chart's slot without
 * meaning "clear it": an older bundle that predates the field sends the slot
 * without it, and the stored choice is carried forward.
 */
const PRESERVED_CHART_FIELDS = ["rangePoints", "overlayLines"] as const;

export async function layoutToStore(
  userId: string,
  incoming: Partial<DashboardLayout>,
  held: readonly HeroItemKind[] = [],
): Promise<DashboardLayout> {
  let toSerialize = incoming;
  const needsHeldKindRead =
    held.length > 0 && toSerialize.enabledHeroItemKinds !== undefined;
  const incomingChartOverlayPrefs = toSerialize.chartOverlayPrefs;
  const needsChartFieldPreserve =
    incomingChartOverlayPrefs !== undefined &&
    CHART_OVERLAY_KEYS.some((chartKey) => {
      const prefs = incomingChartOverlayPrefs[chartKey];
      return (
        prefs !== undefined &&
        PRESERVED_CHART_FIELDS.some((field) => prefs[field] === undefined)
      );
    });
  // A widget that arrives without `pinned` comes from a client that does not
  // know the field (every app build before it); its stored pin stays.
  const needsPinPreserve =
    toSerialize.widgets?.some((w) => w.pinned === undefined) ?? false;
  // Tile flags are settled against the stored layout unless the save marks
  // its tiles as chosen.
  const needsTileSettle =
    toSerialize.widgets !== undefined && toSerialize.tilesCustomized !== true;
  const needsPreserveRead =
    layoutNeedsPreserveRead(toSerialize) ||
    needsChartFieldPreserve ||
    needsPinPreserve ||
    needsTileSettle ||
    needsHeldKindRead;
  if (needsPreserveRead) {
    const existing = await prisma.user.findUnique({
      where: { id: userId },
      select: { dashboardWidgetsJson: true },
    });
    const existingLayout = resolveDashboardLayout(
      existing?.dashboardWidgetsJson,
    );
    toSerialize = await settleTileChoice(
      existingLayout,
      mergePreservedLayoutFields(toSerialize, existingLayout),
      () => deliveredDefaultTiles(userId, existingLayout),
    );

    if (needsPinPreserve && toSerialize.widgets) {
      const pinned = new Set(
        existingLayout.widgets.filter((w) => w.pinned).map((w) => w.id),
      );
      toSerialize = {
        ...toSerialize,
        widgets: toSerialize.widgets.map((w) =>
          w.pinned === undefined && pinned.has(w.id)
            ? { ...w, pinned: true }
            : w,
        ),
      };
    }

    if (needsHeldKindRead && toSerialize.enabledHeroItemKinds) {
      const stored = new Set(existingLayout.enabledHeroItemKinds);
      const sent = new Set(toSerialize.enabledHeroItemKinds);
      for (const kind of held) {
        if (stored.has(kind)) sent.add(kind);
        else sent.delete(kind);
      }
      toSerialize = {
        ...toSerialize,
        enabledHeroItemKinds: HERO_ITEM_KINDS.filter((kind) => sent.has(kind)),
      };
    }

    if (needsChartFieldPreserve && toSerialize.chartOverlayPrefs) {
      let mergedChartOverlayPrefs = toSerialize.chartOverlayPrefs;
      for (const chartKey of CHART_OVERLAY_KEYS) {
        const incomingPrefs = toSerialize.chartOverlayPrefs[chartKey];
        const storedPrefs = existingLayout.chartOverlayPrefs?.[chartKey];
        if (incomingPrefs === undefined || storedPrefs === undefined) continue;
        let merged = incomingPrefs;
        for (const field of PRESERVED_CHART_FIELDS) {
          if (merged[field] === undefined && storedPrefs[field] !== undefined) {
            merged = { ...merged, [field]: storedPrefs[field] };
          }
        }
        if (merged !== incomingPrefs) {
          if (mergedChartOverlayPrefs === toSerialize.chartOverlayPrefs) {
            mergedChartOverlayPrefs = { ...toSerialize.chartOverlayPrefs };
          }
          mergedChartOverlayPrefs[chartKey] = merged;
        }
      }
      toSerialize = {
        ...toSerialize,
        chartOverlayPrefs: mergedChartOverlayPrefs,
      };
    }
  }
  return serializeDashboardLayout(toSerialize as DashboardLayout);
}
