/**
 * The dashboard snapshot serves the default tile set through the real route
 * against Postgres: an account with ten metrics measured lately and a stored
 * layout it never chose (another client's order, every tile on) gets six
 * tiles, in priority order, and the published layout switches every other
 * tile off. A stale metric does not count, and a pinned tile keeps the
 * owner's whole set.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { cookieJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";
import { invalidateUserTimezone } from "@/lib/tz/resolver";
import { invalidateUserDashboardWidgets } from "@/lib/cache/invalidate";
import { DEFAULT_DASHBOARD_LAYOUT } from "@/lib/dashboard-layout";
import type { MeasurementType } from "@/generated/prisma/client";

vi.mock("next/headers", async () => {
  const { cookieJar, headerJar } = await import("./mock-next-headers");
  return {
    headers: vi.fn(async () => ({
      get: (name: string) => headerJar.get(name.toLowerCase()) ?? null,
    })),
    cookies: vi.fn(async () => ({
      get: (name: string) => {
        const value = cookieJar.get(name);
        return value ? { name, value } : undefined;
      },
      set: (name: string, value: string) => cookieJar.set(name, value),
      delete: (name: string) => cookieJar.delete(name),
    })),
  };
});

const prisma = getPrismaClient();
const USER = "default-tiles";

/** Every widget on, in reverse order: a layout another client wrote. */
const foreignLayout = {
  ...DEFAULT_DASHBOARD_LAYOUT,
  widgets: [...DEFAULT_DASHBOARD_LAYOUT.widgets]
    .reverse()
    .map((w, order) => ({ ...w, tileVisible: w.tileVisible, order })),
};

const TYPES: Array<[MeasurementType, string, number, number]> = [
  // type, unit, value, days since the latest reading
  ["BLOOD_PRESSURE_SYS", "mmHg", 125, 0],
  ["BLOOD_PRESSURE_DIA", "mmHg", 80, 0],
  ["RESTING_HEART_RATE", "bpm", 60, 0],
  ["ACTIVITY_STEPS", "steps", 8000, 0],
  ["OXYGEN_SATURATION", "%", 97, 0],
  ["RESPIRATORY_RATE", "/min", 15, 0],
  ["TOTAL_BODY_WATER", "%", 55, 3],
  ["BONE_MASS", "kg", 3, 3],
  ["VO2_MAX", "ml/kg/min", 40, 5],
  ["HEART_RATE_VARIABILITY", "ms", 45, 1],
  // Weight last measured half a year ago: not current.
  ["WEIGHT", "kg", 80, 180],
];

async function snapshotTiles() {
  invalidateUserDashboardWidgets(USER);
  const { GET } = await import("@/app/api/dashboard/snapshot/route");
  const res = await GET(new Request("http://localhost/api/dashboard/snapshot"));
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    data: {
      layout: { widgets: Array<{ id: string; tileVisible?: boolean }> };
      tiles: { defaultTiles?: string[] | null; order?: string[] };
    };
  };
  return body.data;
}

beforeAll(async () => {
  await truncateAllTables(prisma);
  await prisma.user.create({
    data: {
      id: USER,
      username: USER,
      email: `${USER}@example.test`,
      timezone: "Europe/Berlin",
      locale: "en",
      dashboardWidgetsJson: foreignLayout,
    },
  });
  invalidateUserTimezone(USER);
  const now = Date.now();
  await prisma.measurement.createMany({
    data: TYPES.flatMap(([type, unit, value, ago]) =>
      [0, 1, 2].map((i) => ({
        id: `${USER}-${type}-${i}`,
        userId: USER,
        type,
        unit,
        source: "MANUAL" as const,
        value,
        measuredAt: new Date(now - ((ago + i) * 86_400_000 + 3_600_000)),
      })),
    ),
  });
  const session = await prisma.session.create({
    data: { userId: USER, expiresAt: new Date(Date.now() + 60 * 60_000) },
  });
  cookieJar.set("healthlog_session", session.id);
}, 120_000);

describe("tiles.defaultTiles on the dashboard snapshot (real Postgres)", () => {
  it("serves at most six current tiles and switches the rest off", async () => {
    const { layout, tiles } = await snapshotTiles();
    expect(tiles.defaultTiles).toEqual([
      "bp",
      "pulse",
      "steps",
      "oxygenSaturation",
      "hrv",
      "respiratoryRate",
    ]);
    const on = layout.widgets.filter((w) => w.tileVisible).map((w) => w.id);
    expect(on.sort()).toEqual([...(tiles.defaultTiles ?? [])].sort());
    expect([...(tiles.order ?? [])].sort()).toEqual(on.sort());
  });

  it("keeps the owner's set once a tile is pinned", async () => {
    await prisma.user.update({
      where: { id: USER },
      data: {
        dashboardWidgetsJson: {
          ...foreignLayout,
          widgets: foreignLayout.widgets.map((w) =>
            w.id === "boneMass" ? { ...w, pinned: true } : w,
          ),
        },
      },
    });
    const { tiles } = await snapshotTiles();
    expect(tiles.defaultTiles).toBeNull();
    expect(tiles.order?.[0]).toBe("boneMass");
    expect(tiles.order?.length).toBeGreaterThan(6);
  });
});
