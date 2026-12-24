/**
 * Migration 0693: the deprecated tile pin leaves the stored layout, and every
 * tile keeps the state it showed before. A pinned tile that was on stays on;
 * a pinned tile its owner had switched off stays off, since the pin never
 * showed it. The chart switch is untouched, and an account with a pin keeps
 * its tile choice as `tilesCustomized`.
 *
 * The container applies every migration before any row exists, so the test
 * seeds the layouts and runs the shipped file again, read from disk rather
 * than copied. A second run proves it idempotent.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";

const MIGRATION = join(
  process.cwd(),
  "prisma/migrations/0693_dashboard_layout_drop_pin/migration.sql",
);

type Widget = {
  id: string;
  visible: boolean;
  tileVisible?: boolean;
  order: number;
  pinned?: boolean;
};

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
});

async function seed(id: string, widgets: Widget[]) {
  await getPrismaClient().user.create({
    data: {
      id,
      username: id,
      email: `${id}@example.test`,
      dashboardWidgetsJson: { version: 1, widgets } as never,
    },
  });
}

async function stored(id: string) {
  const user = await getPrismaClient().user.findUniqueOrThrow({
    where: { id },
    select: { dashboardWidgetsJson: true },
  });
  return user.dashboardWidgetsJson as {
    widgets: Widget[];
    tilesCustomized?: boolean;
  };
}

describe("0693 — the tile pin leaves the layout", () => {
  it("keeps a pinned tile's own state: on stays on, off stays off", async () => {
    await seed("pins", [
      {
        id: "weight",
        visible: true,
        tileVisible: true,
        order: 0,
        pinned: true,
      },
      // Pinned in 1.50, then switched off: hidden until now, so it stays off.
      {
        id: "sleep",
        visible: true,
        tileVisible: false,
        order: 1,
        pinned: true,
      },
      // A legacy entry without `tileVisible`: `visible` stood for the tile.
      { id: "steps", visible: false, order: 2, pinned: true },
      { id: "bp", visible: false, tileVisible: true, order: 3 },
    ]);
    await seed("no-pin", [
      { id: "sleep", visible: true, tileVisible: false, order: 0 },
    ]);

    const sql = readFileSync(MIGRATION, "utf8");
    await getPrismaClient().$executeRawUnsafe(sql);

    const pins = await stored("pins");
    expect(pins.tilesCustomized).toBe(true);
    expect(pins.widgets.some((w) => "pinned" in w)).toBe(false);
    expect(pins.widgets).toEqual([
      { id: "weight", visible: true, tileVisible: true, order: 0 },
      { id: "sleep", visible: true, tileVisible: false, order: 1 },
      { id: "steps", visible: false, tileVisible: false, order: 2 },
      { id: "bp", visible: false, tileVisible: true, order: 3 },
    ]);

    // A layout without a pin is not touched at all.
    const untouched = await stored("no-pin");
    expect(untouched.tilesCustomized).toBeUndefined();
    expect(untouched.widgets).toEqual([
      { id: "sleep", visible: true, tileVisible: false, order: 0 },
    ]);

    // Idempotent.
    await getPrismaClient().$executeRawUnsafe(sql);
    expect(await stored("pins")).toEqual(pins);
  });
});
