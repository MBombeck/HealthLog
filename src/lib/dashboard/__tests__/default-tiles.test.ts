import { describe, expect, it } from "vitest";

import {
  applyDefaultTiles,
  DEFAULT_TILE_PRIORITY,
  isTileChoiceDeliberate,
  MAX_DEFAULT_TILES,
  resolveDefaultTiles,
  tileRecency,
} from "@/lib/dashboard/default-tiles";
import { TILE_CAPABLE_WIDGET_IDS } from "@/lib/dashboard/tile-widgets";
import {
  DEFAULT_DASHBOARD_LAYOUT,
  resolveDashboardLayout,
  serializeDashboardLayout,
  type DashboardLayout,
} from "@/lib/dashboard-layout";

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

  it("shows fewer when fewer have data, an even count unless one", () => {
    const of = (ids: string[]) =>
      resolveDefaultTiles(allOn, (id) => ids.includes(id));
    expect(of([])).toEqual([]);
    expect(of(["weight"])).toEqual(["weight"]);
    expect(of(["weight", "bp"])).toEqual(["bp", "weight"]);
    expect(of(["weight", "bp", "mood"])).toEqual(["bp", "weight"]);
    expect(of(["weight", "bp", "mood", "sleep", "hrv"])).toEqual([
      "bp",
      "sleep",
      "weight",
      "mood",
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

  it("does not read order or switched-off tiles as a choice", () => {
    // A layout another client wrote with its own default order and set.
    const widgets = [...DEFAULT_DASHBOARD_LAYOUT.widgets]
      .reverse()
      .map((w, order) => ({
        ...w,
        order,
        tileVisible: w.id === "hrv" ? false : w.tileVisible,
      }));
    expect(
      isTileChoiceDeliberate(
        resolveDashboardLayout({ ...DEFAULT_DASHBOARD_LAYOUT, widgets }),
      ),
    ).toBe(false);
  });

  it("reads the marker, a pin, or a tile the default leaves off as a choice", () => {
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
    expect(edit({ pinned: true }, "weight")).toBe(true);
    expect(edit({ tileVisible: true }, "energyIntake")).toBe(true);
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
