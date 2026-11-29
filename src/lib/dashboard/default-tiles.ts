/**
 * The start page's default tile set: at most six tiles, picked from a fixed
 * priority list among the metrics with recent data.
 *
 * An account that never chose its tiles gets this set; one that did keeps
 * exactly its own. A choice counts as made when the layout says so
 * (`tilesCustomized`, written by the settings screen on a tile edit) or when
 * the stored layout shows one: a pinned tile, or a tile switched on that the
 * default leaves off. Order and switched-off tiles say nothing on their own,
 * because the iPhone app wrote its own default order and set into every
 * layout it saved. A tile the layout switched off is never picked.
 *
 * Pure and shared: the snapshot builder resolves the set once and publishes
 * it, and both clients render what it serves.
 */
import {
  DEFAULT_DASHBOARD_LAYOUT,
  type DashboardLayout,
} from "@/lib/dashboard-layout";

import {
  TILE_CAPABLE_WIDGET_IDS,
  TILE_TYPES,
  type TileCapableWidgetId,
} from "./tile-widgets";

/** The most tiles the default set holds: one row on a desktop, three on a phone. */
export const MAX_DEFAULT_TILES = 6;

/** A metric counts as current while its latest reading is this recent. */
export const DEFAULT_TILE_RECENT_DAYS = 90;

/** Which tiles fill the default set, first come first served. */
export const DEFAULT_TILE_PRIORITY = [
  "bp",
  "pulse",
  "sleep",
  "steps",
  "weight",
  "mood",
  "glucose",
  "oxygenSaturation",
  "hrv",
  "respiratoryRate",
  "bodyFat",
  "vo2Max",
  "muscleMass",
  "totalBodyWater",
  "boneMass",
  "wristTemperature",
  "bpInTarget",
  "waterIntake",
  "energyIntake",
] as const satisfies readonly TileCapableWidgetId[];

const TILE_IDS: ReadonlySet<string> = new Set(TILE_CAPABLE_WIDGET_IDS);

const tileOn = (w: { tileVisible?: boolean; visible: boolean }) =>
  w.tileVisible ?? w.visible;

const DEFAULT_TILE_ON: ReadonlyMap<string, boolean> = new Map(
  DEFAULT_DASHBOARD_LAYOUT.widgets.map((w) => [w.id, tileOn(w)]),
);

/** Whether the layout holds a tile set its owner chose. */
export function isTileChoiceDeliberate(
  layout: Pick<DashboardLayout, "widgets" | "tilesCustomized">,
): boolean {
  if (layout.tilesCustomized === true) return true;
  return layout.widgets.some(
    (w) =>
      TILE_IDS.has(w.id) &&
      (w.pinned === true || (tileOn(w) && DEFAULT_TILE_ON.get(w.id) === false)),
  );
}

/**
 * The default set, in priority order: the first six tiles that are switched
 * on and have recent data. An odd count above one drops its last tile, so a
 * phone's two columns never end on a lone tile.
 */
export function resolveDefaultTiles(
  layout: Pick<DashboardLayout, "widgets">,
  hasRecentData: (widgetId: TileCapableWidgetId) => boolean,
): TileCapableWidgetId[] {
  const on = new Set(layout.widgets.filter(tileOn).map((w) => w.id));
  const picked = DEFAULT_TILE_PRIORITY.filter(
    (id) => on.has(id) && hasRecentData(id),
  ).slice(0, MAX_DEFAULT_TILES);
  return picked.length > 1 && picked.length % 2 === 1
    ? picked.slice(0, -1)
    : picked;
}

/**
 * The layout with only the default set's tiles switched on. Charts and
 * every other preference stay as they are.
 */
export function applyDefaultTiles<L extends Pick<DashboardLayout, "widgets">>(
  layout: L,
  tiles: readonly string[],
): L {
  const keep = new Set(tiles);
  return {
    ...layout,
    widgets: layout.widgets.map((w) => ({ ...w, tileVisible: keep.has(w.id) })),
  };
}

/**
 * Whether a tile has a reading from the last `DEFAULT_TILE_RECENT_DAYS`
 * days: the latest reading of any type it shows, the latest mood day for
 * mood, the blood pressure readings for the in-target share.
 */
export function tileRecency(input: {
  lastSeenByType: Record<string, { lastSeenAt: string } | null | undefined>;
  /** The latest mood day, `YYYY-MM-DD`, or null. */
  lastMoodDay: string | null;
  now: Date;
}): (widgetId: TileCapableWidgetId) => boolean {
  const since = input.now.getTime() - DEFAULT_TILE_RECENT_DAYS * 86_400_000;
  const recent = (iso: string | null | undefined) =>
    iso != null && Date.parse(iso) >= since;
  return (id) => {
    if (id === "mood") {
      return recent(input.lastMoodDay && `${input.lastMoodDay}T23:59:59Z`);
    }
    const types = TILE_TYPES[id === "bpInTarget" ? "bp" : id] ?? [];
    return types.some((type) => recent(input.lastSeenByType[type]?.lastSeenAt));
  };
}

/**
 * The layout a snapshot publishes, and its default set: an account that
 * never chose its tiles gets the default set, and every other tile is
 * switched off, so the web strip, `tiles.order` and the app show the same
 * tiles. `defaultTiles` is null once the owner chose.
 */
export function withDefaultTiles<L extends DashboardLayout>(
  stored: DashboardLayout,
  published: L,
  data: {
    lastSeenByType: Record<string, { lastSeenAt: string } | null | undefined>;
    moodEntries: ReadonlyArray<{ date: string }>;
    now: Date;
  },
): { layout: L; defaultTiles: TileCapableWidgetId[] | null } {
  if (isTileChoiceDeliberate(stored)) {
    return { layout: published, defaultTiles: null };
  }
  const lastMoodDay = data.moodEntries.reduce<string | null>(
    (latest, e) => (latest === null || e.date > latest ? e.date : latest),
    null,
  );
  const defaultTiles = resolveDefaultTiles(
    published,
    tileRecency({
      lastSeenByType: data.lastSeenByType,
      lastMoodDay,
      now: data.now,
    }),
  );
  return { layout: applyDefaultTiles(published, defaultTiles), defaultTiles };
}
