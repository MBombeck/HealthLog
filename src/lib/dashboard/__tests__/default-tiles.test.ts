import { describe, expect, it } from "vitest";

import {
  applyDefaultTiles,
  DEFAULT_TILE_PRIORITY,
  DEFAULT_TILES_EVEN_COUNT,
  isTileChoiceDeliberate,
  MAX_DEFAULT_TILES,
  resolveDefaultTiles,
  settleTileChoice,
  tileRecency,
  withDefaultTiles,
} from "@/lib/dashboard/default-tiles";
import { TILE_CAPABLE_WIDGET_IDS } from "@/lib/dashboard/tile-widgets";
import {
  DEFAULT_DASHBOARD_LAYOUT,
  resolveDashboardLayout,
  serializeDashboardLayout,
  type DashboardLayout,
} from "@/lib/dashboard-layout";

const TILE_IDS: ReadonlySet<string> = new Set(TILE_CAPABLE_WIDGET_IDS);

const everyTile = () => true;

/** Every tile switched on, in catalogue order. */
const allOn: DashboardLayout = {
  ...DEFAULT_DASHBOARD_LAYOUT,
  widgets: TILE_CAPABLE_WIDGET_IDS.map((id, order) => ({
    id,
    visible: true,
    tileVisible: true,
    order,
  })),
};

describe("resolveDefaultTiles", () => {
  it("never holds more than six tiles, whatever has data", () => {
    // The guard: every tile on, every tile with data, the default layout and
    // the all-on one alike.
    for (const layout of [DEFAULT_DASHBOARD_LAYOUT, allOn]) {
      const tiles = resolveDefaultTiles(layout, everyTile);
      expect(tiles.length).toBeLessThanOrEqual(MAX_DEFAULT_TILES);
      expect(tiles).toHaveLength(6);
    }
    // And for every prefix of the priority list with data.
    for (let n = 0; n <= DEFAULT_TILE_PRIORITY.length; n++) {
      const have = new Set<string>(DEFAULT_TILE_PRIORITY.slice(0, n));
      const tiles = resolveDefaultTiles(allOn, (id) => have.has(id));
      expect(tiles.length).toBeLessThanOrEqual(MAX_DEFAULT_TILES);
    }
  });

  it("fills from the priority list in its order", () => {
    expect(resolveDefaultTiles(allOn, everyTile)).toEqual([
      "bp",
      "pulse",
      "sleep",
      "steps",
      "weight",
      "mood",
    ]);
  });

  it("skips tiles without recent data and moves down the list", () => {
    const have = new Set([
      "bp",
      "pulse",
      "steps",
      "sleep",
      "oxygenSaturation",
      "respiratoryRate",
      "mood",
      "totalBodyWater",
      "boneMass",
      "vo2Max",
    ]);
    expect(resolveDefaultTiles(allOn, (id) => have.has(id))).toEqual([
      "bp",
      "pulse",
      "sleep",
      "steps",
      "mood",
      "oxygenSaturation",
    ]);
  });

  it("shows every tile with data up to six, an odd count included", () => {
    // A metric is never hidden only to even a row: three or five fit a
    // desktop row, and a phone ends on a half row.
    expect(DEFAULT_TILES_EVEN_COUNT).toBe(false);
    const of = (ids: string[]) =>
      resolveDefaultTiles(allOn, (id) => ids.includes(id));
    expect(of([])).toEqual([]);
    expect(of(["weight"])).toEqual(["weight"]);
    expect(of(["weight", "bp"])).toEqual(["bp", "weight"]);
    expect(of(["weight", "bp", "pulse"])).toEqual(["bp", "pulse", "weight"]);
    expect(of(["weight", "bp", "mood", "sleep", "hrv"])).toEqual([
      "bp",
      "sleep",
      "weight",
      "mood",
      "hrv",
    ]);
  });

  it("never picks a tile the layout switched off", () => {
    const layout = {
      ...allOn,
      widgets: allOn.widgets.map((w) =>
        w.id === "bp" ? { ...w, tileVisible: false } : w,
      ),
    };
    expect(resolveDefaultTiles(layout, everyTile)).not.toContain("bp");
  });
});

describe("isTileChoiceDeliberate", () => {
  it("reads an untouched layout as the default", () => {
    expect(isTileChoiceDeliberate(DEFAULT_DASHBOARD_LAYOUT)).toBe(false);
    expect(isTileChoiceDeliberate(resolveDashboardLayout(null))).toBe(false);
  });

  it("does not read order alone as a choice", () => {
    // A layout another client wrote with its own default order.
    const widgets = [...DEFAULT_DASHBOARD_LAYOUT.widgets]
      .reverse()
      .map((w, order) => ({ ...w, order }));
    expect(
      isTileChoiceDeliberate(
        resolveDashboardLayout({ ...DEFAULT_DASHBOARD_LAYOUT, widgets }),
      ),
    ).toBe(false);
  });

  it("reads a tile switched off against the default as a choice", () => {
    const widgets = DEFAULT_DASHBOARD_LAYOUT.widgets.map((w) =>
      w.id === "hrv" ? { ...w, tileVisible: false } : w,
    );
    expect(
      isTileChoiceDeliberate(
        resolveDashboardLayout({ ...DEFAULT_DASHBOARD_LAYOUT, widgets }),
      ),
    ).toBe(true);
  });

  it("reads the marker, or a tile switched against the default, as a choice", () => {
    expect(
      isTileChoiceDeliberate({
        ...DEFAULT_DASHBOARD_LAYOUT,
        tilesCustomized: true,
      }),
    ).toBe(true);
    const edit = (patch: Record<string, unknown>, id: string) =>
      isTileChoiceDeliberate({
        ...DEFAULT_DASHBOARD_LAYOUT,
        widgets: DEFAULT_DASHBOARD_LAYOUT.widgets.map((w) =>
          w.id === id ? { ...w, ...patch } : w,
        ),
      });
    expect(edit({ tileVisible: true }, "energyIntake")).toBe(true);
    // A deprecated pin is no choice and switches nothing on.
    expect(edit({ pinned: true }, "weight")).toBe(false);
    expect(edit({ pinned: true }, "energyIntake")).toBe(false);
  });

  it("reads a stored pin from before 1.51 as the choice 0693 made of it", () => {
    // A layout that reaches storage past the migration (a settings backup
    // from before 1.51, restored) still holds its pins.
    const pinned = {
      ...DEFAULT_DASHBOARD_LAYOUT,
      widgets: DEFAULT_DASHBOARD_LAYOUT.widgets.map((w) =>
        w.id === "weight" ? { ...w, pinned: true } : w,
      ),
    };
    const read = resolveDashboardLayout(pinned);
    expect(read.tilesCustomized).toBe(true);
    expect(isTileChoiceDeliberate(read)).toBe(true);
    expect(read.widgets.some((w) => "pinned" in w)).toBe(false);
  });

  it("keeps the marker through storage and drops it on a reset", () => {
    const stored = serializeDashboardLayout({
      ...DEFAULT_DASHBOARD_LAYOUT,
      tilesCustomized: true,
    });
    expect(resolveDashboardLayout(stored).tilesCustomized).toBe(true);
    const untouched = serializeDashboardLayout(DEFAULT_DASHBOARD_LAYOUT);
    expect("tilesCustomized" in untouched).toBe(false);
    const reset = serializeDashboardLayout({
      ...resolveDashboardLayout(stored),
      tilesCustomized: undefined,
    });
    expect(isTileChoiceDeliberate(resolveDashboardLayout(reset))).toBe(false);
  });
});

describe("withDefaultTiles", () => {
  const data = {
    lastSeenByType: Object.fromEntries(
      [
        "WEIGHT",
        "BLOOD_PRESSURE_SYS",
        "RESTING_HEART_RATE",
        "BODY_FAT",
        "SLEEP_DURATION",
        "ACTIVITY_STEPS",
        "BLOOD_GLUCOSE",
        "VO2_MAX",
        "HEART_RATE_VARIABILITY",
        "OXYGEN_SATURATION",
        "RESPIRATORY_RATE",
        "MUSCLE_MASS",
        "TOTAL_BODY_WATER",
        "BONE_MASS",
      ].map((type) => [type, { lastSeenAt: "2026-11-28T07:00:00Z" }]),
    ),
    moodEntries: [{ date: "2026-11-28" }],
    now: new Date("2026-11-29T10:00:00Z"),
  };

  it("keeps all ten tiles of an account that hid the rest", () => {
    // An existing account switched tiles off long ago; ten stay on, all of
    // them with data. It chose, so it keeps exactly its ten.
    const ten = new Set([
      "weight",
      "bp",
      "pulse",
      "bodyFat",
      "mood",
      "sleep",
      "steps",
      "glucose",
      "vo2Max",
      "hrv",
    ]);
    const stored = resolveDashboardLayout({
      ...DEFAULT_DASHBOARD_LAYOUT,
      widgets: DEFAULT_DASHBOARD_LAYOUT.widgets.map((w) =>
        TILE_IDS.has(w.id) ? { ...w, tileVisible: ten.has(w.id) } : w,
      ),
    });
    const { layout, defaultTiles } = withDefaultTiles(stored, stored, data);
    expect(defaultTiles).toBeNull();
    const on = layout.widgets
      .filter((w) => TILE_IDS.has(w.id))
      .filter((w) => w.tileVisible)
      .map((w) => w.id);
    expect(on).toHaveLength(10);
    expect(new Set(on)).toEqual(ten);
  });

  it("gives an untouched layout the default set", () => {
    const { defaultTiles } = withDefaultTiles(
      DEFAULT_DASHBOARD_LAYOUT,
      DEFAULT_DASHBOARD_LAYOUT,
      data,
    );
    expect(defaultTiles).toEqual([
      "bp",
      "pulse",
      "sleep",
      "steps",
      "weight",
      "mood",
    ]);
  });
});

describe("settleTileChoice", () => {
  const stored = resolveDashboardLayout(null);
  const served = applyDefaultTiles(stored, ["bp", "pulse", "weight"]);
  const delivered = (tiles: string[] | null) => async () => tiles;
  const tileOnIds = (l: { widgets?: DashboardLayout["widgets"] }) =>
    (l.widgets ?? [])
      .filter((w) => w.tileVisible)
      .map((w) => w.id)
      .sort();

  it("keeps the stored tiles when a save sends the served set back", async () => {
    const out = await settleTileChoice(
      stored,
      served,
      delivered(["bp", "pulse", "weight"]),
    );
    expect(out.tilesCustomized).toBeUndefined();
    expect(tileOnIds(out)).toEqual(tileOnIds(stored));
    expect(isTileChoiceDeliberate(resolveDashboardLayout(out))).toBe(false);
  });

  it("stores a tile hidden from the served six by a client that does not mark it", async () => {
    // The default set is six; an app build without `tilesCustomized` hides
    // one and sends five, every one of them on in the stored layout.
    const six = ["bp", "pulse", "sleep", "steps", "weight", "mood"];
    const five = applyDefaultTiles(
      stored,
      six.filter((id) => id !== "sleep"),
    );
    const out = await settleTileChoice(stored, five, delivered(six));
    expect(out.tilesCustomized).toBe(true);
    expect(tileOnIds(out)).toEqual(
      ["bp", "pulse", "steps", "weight", "mood"].sort(),
    );
    expect(isTileChoiceDeliberate(resolveDashboardLayout(out))).toBe(true);
  });

  it("reads the served set only when the save could be an echo", async () => {
    let reads = 0;
    const counted = async () => {
      reads += 1;
      return ["bp"];
    };
    const edited = {
      ...stored,
      widgets: stored.widgets.map((w) =>
        w.id === "hrv" ? { ...w, tileVisible: false } : w,
      ),
    };
    await settleTileChoice(stored, stored, counted);
    await settleTileChoice(stored, edited, counted);
    expect(reads).toBe(0);
  });

  it("stores and marks a tile edit, marked or not", async () => {
    const edited = {
      ...stored,
      widgets: stored.widgets.map((w) =>
        w.id === "hrv" ? { ...w, tileVisible: false } : w,
      ),
    };
    const out = await settleTileChoice(stored, edited, delivered(null));
    expect(out.tilesCustomized).toBe(true);
    expect(tileOnIds(out)).not.toContain("hrv");
    const marked = await settleTileChoice(
      stored,
      { ...served, tilesCustomized: true },
      delivered(null),
    );
    expect(tileOnIds(marked)).toEqual(["bp", "pulse", "weight"]);
    // A deprecated pin on a served tile changes nothing: no choice.
    const pinned = await settleTileChoice(
      stored,
      {
        ...served,
        widgets: served.widgets.map((w) =>
          w.id === "bp" ? { ...w, pinned: true } : w,
        ),
      },
      delivered(["bp", "pulse", "weight"]),
    );
    expect(pinned.tilesCustomized).toBeUndefined();
  });

  it("stores what an account that already chose sends", async () => {
    const chosen = { ...stored, tilesCustomized: true };
    expect(await settleTileChoice(chosen, served, delivered(null))).toBe(
      served,
    );
  });
});

describe("applyDefaultTiles", () => {
  it("switches every other tile off and leaves the charts alone", () => {
    const out = applyDefaultTiles(DEFAULT_DASHBOARD_LAYOUT, ["bp", "mood"]);
    expect(out.widgets.filter((w) => w.tileVisible).map((w) => w.id)).toEqual([
      "bp",
      "mood",
    ]);
    expect(out.widgets.map((w) => w.visible)).toEqual(
      DEFAULT_DASHBOARD_LAYOUT.widgets.map((w) => w.visible),
    );
  });
});

describe("tileRecency", () => {
  const now = new Date("2026-11-29T10:00:00Z");
  const recent = tileRecency({
    lastSeenByType: {
      RESTING_HEART_RATE: null,
      PULSE: { lastSeenAt: "2026-11-28T07:00:00Z" },
      WEIGHT: { lastSeenAt: "2026-06-01T07:00:00Z" },
      BLOOD_PRESSURE_SYS: { lastSeenAt: "2026-10-01T07:00:00Z" },
    },
    lastMoodDay: "2026-09-01",
    now,
  });

  it("counts a reading of any type the tile shows within 90 days", () => {
    expect(recent("pulse")).toBe(true);
    expect(recent("bp")).toBe(true);
    expect(recent("bpInTarget")).toBe(true);
    expect(recent("weight")).toBe(false);
    expect(recent("sleep")).toBe(false);
  });

  it("reads mood from its latest day", () => {
    expect(recent("mood")).toBe(true);
    expect(
      tileRecency({ lastSeenByType: {}, lastMoodDay: "2026-08-01", now })(
        "mood",
      ),
    ).toBe(false);
    expect(
      tileRecency({ lastSeenByType: {}, lastMoodDay: null, now })("mood"),
    ).toBe(false);
  });
});
