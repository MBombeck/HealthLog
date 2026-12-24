/**
 * What `computedAt` may and may not do (`@/lib/measurements/computed-at`),
 * through the real routes and against a real Postgres:
 *
 *   - a time from a phone whose clock runs ahead never holds a day against
 *     the totals after it, whether it arrives now or is stored already;
 *   - a total sent again unchanged takes the later time, so one computed in
 *     between and delivered late stays out, and nothing else moves;
 *   - an emptied water day remembers when it was found empty, as an emptied
 *     step day does.
 *
 * And the two places a deletion could be read wrong: a refused total beside a
 * tombstone leaves the live row alone, and a restore of a file from before
 * tombstones said who deleted them asks the audit log.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DELETE as deleteByExternalIds } from "@/app/api/measurements/by-external-ids/route";
import { POST as postHealthConnect } from "@/app/api/health-connect/batch/route";
import { POST as pair } from "@/app/api/health-connect/pair/route";
import { POST as mintPairing } from "@/app/api/health-connect/pairing/route";
import { POST as postNutrients } from "@/app/api/nutrients/batch/route";
import { restoreMealEntries } from "@/lib/export/nutrients-backup";
import {
  reconcileExternalMeasurement,
  reconcileExternalMeasurements,
} from "@/lib/measurements/reconcile-external-measurement";
import type { ExternalMeasurementWrite } from "@/lib/measurements/reconcile-contract";

import { anonymous, callRoute, type RouteAuth } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn().mockResolvedValue(undefined),
}));

const prisma = getPrismaClient();
beforeEach(() => truncateAllTables(prisma));

const T1 = "2026-12-20T08:00:00.000Z";
const T2 = "2026-12-20T09:00:00.000Z";
const T3 = "2026-12-20T10:00:00.000Z";
const T4 = "2026-12-20T11:00:00.000Z";
const AHEAD = "2031-01-01T00:00:00.000Z";
const DAY = "2026-12-19";

async function person() {
  const user = await makeUser({
    timezone: "UTC",
    modulePreferencesJson: { nutrients: true },
  });
  return { user, session: await makeSession(user) };
}

async function phone() {
  const p = await person();
  const minted = await callRoute<{ code: string }>(mintPairing, {
    method: "POST",
    route: "/api/health-connect/pairing",
    auth: p.session,
  });
  const paired = await callRoute<{ token: string; deviceId: string }>(pair, {
    method: "POST",
    route: "/api/health-connect/pair",
    auth: anonymous,
    body: {
      code: minted.data.code,
      installId: "install-computed-at",
      deviceModel: "Pixel-8",
    },
  });
  const device = await prisma.device.findUniqueOrThrow({
    where: { id: paired.data.deviceId },
    select: { apiToken: { select: { id: true, permissions: true } } },
  });
  const auth: RouteAuth = {
    kind: "bearer",
    userId: p.user.id,
    token: paired.data.token,
    tokenId: device.apiToken!.id,
    permissions: device.apiToken!.permissions,
  };
  return { user: p.user, auth };
}

const verdict = (r: { status: string; reason?: string }) =>
  r.reason ?? r.status;

let seq = 0;
async function total(
  auth: RouteAuth,
  metric: "STEPS_COUNT_TOTAL" | "HYDRATION_VOLUME_TOTAL",
  value: number,
  computedAt?: string,
  replaces?: number | null,
) {
  const res = await callRoute<{
    results: Array<{ status: string; reason?: string }>;
  }>(postHealthConnect, {
    method: "POST",
    route: "/api/health-connect/batch",
    auth,
    headers: { "Idempotency-Key": `computed-at-${++seq}-${Date.now()}` },
    body: {
      phase: "live",
      aggregates: [
        {
          metric,
          day: DAY,
          value,
          ...(computedAt && { computedAt }),
          ...(replaces !== undefined && { replaces }),
        },
      ],
    },
  });
  expect(res.status).toBe(200);
  return verdict(res.data.results[0]!);
}

async function protein(
  auth: RouteAuth,
  amount: number,
  computedAt: string,
  replaces?: number | null,
) {
  const res = await callRoute<{
    entries: Array<{ status: string; reason?: string }>;
  }>(postNutrients, {
    method: "POST",
    route: "/api/nutrients/batch",
    auth,
    body: {
      entries: [
        {
          day: DAY,
          nutrient: "protein",
          unit: "g",
          amount,
          computedAt,
          ...(replaces !== undefined && { replaces }),
        },
      ],
    },
  });
  expect(res.status).toBe(200);
  return verdict(res.data.entries[0]!);
}

const water = async (userId: string) =>
  (await prisma.nutrientIntakeDay.findFirst({ where: { userId } }))?.amount ??
  null;

const stepsId = "stats:HKQuantityTypeIdentifierStepCount:2026-12-19";
const steps = (
  userId: string,
  value: number,
  computedAt: string | null,
  over: Partial<ExternalMeasurementWrite> = {},
): ExternalMeasurementWrite => ({
  userId,
  type: "ACTIVITY_STEPS",
  source: "APPLE_HEALTH",
  value,
  unit: "steps",
  measuredAt: new Date("2026-12-19T12:00:00.000Z"),
  externalId: stepsId,
  externalSourceVersion: null,
  sleepStage: null,
  deviceType: null,
  aggregationProvenance: "HEALTHKIT_STATISTICS",
  statsComputedAt: computedAt ? new Date(computedAt) : null,
  ...over,
});

describe("a time from a clock that runs ahead", () => {
  it("does not hold a nutrient day against the totals after it", async () => {
    const { user, session } = await person();
    expect(await protein(session, 20, AHEAD)).toBe("inserted");
    const stored = await prisma.nutrientIntakeDay.findFirstOrThrow({
      where: { userId: user.id },
    });
    expect(stored.computedAt!.getTime()).toBeLessThanOrEqual(Date.now());
    const now = new Date(Date.now() + 1000).toISOString();
    expect(await protein(session, 30, now)).toBe("updated");
  });

  it("stored before the rule, it says nothing any more", async () => {
    const { user, session } = await person();
    await protein(session, 20, T1);
    await prisma.nutrientIntakeDay.updateMany({
      where: { userId: user.id },
      data: { computedAt: new Date(AHEAD) },
    });
    expect(await protein(session, 30, T2)).toBe("updated");
    // The order counts again from here.
    expect(await protein(session, 10, T1)).toBe("stale");
  });

  it("holds no Health Connect day, steps or water, new or stored", async () => {
    const { user, auth } = await phone();
    const now = () => new Date(Date.now() + 1000).toISOString();
    expect(await total(auth, "STEPS_COUNT_TOTAL", 500, AHEAD)).toBe("inserted");
    expect(await total(auth, "HYDRATION_VOLUME_TOTAL", 0.5, AHEAD)).toBe(
      "inserted",
    );
    expect(await total(auth, "STEPS_COUNT_TOTAL", 700, now())).toBe("updated");
    expect(await total(auth, "HYDRATION_VOLUME_TOTAL", 0.7, now())).toBe(
      "updated",
    );
    await prisma.measurement.updateMany({
      where: { userId: user.id },
      data: { statsComputedAt: new Date(AHEAD) },
    });
    await prisma.healthConnectPhoneFigure.updateMany({
      where: { userId: user.id },
      data: { computedAt: new Date(AHEAD) },
    });
    expect(await total(auth, "STEPS_COUNT_TOTAL", 900, T1)).toBe("updated");
    expect(await total(auth, "STEPS_COUNT_TOTAL", 0, T2, 900)).toBe("updated");
  });

  it("does not hold a stats: day deleted by external id", async () => {
    const { user, session } = await person();
    const write = (value: number, at: string | null) =>
      prisma.$transaction((tx) =>
        reconcileExternalMeasurement(tx, steps(user.id, value, at)),
      );
    const remove = async (computedAt: string) =>
      (
        await callRoute<{ deletedCount: number }>(deleteByExternalIds, {
          method: "DELETE",
          route: "/api/measurements/by-external-ids",
          auth: session,
          body: { externalIds: [stepsId], computedAt },
        })
      ).data.deletedCount;
    await write(500, T1);
    expect(await remove(AHEAD)).toBe(1);
    const now = new Date(Date.now() + 1000).toISOString();
    expect((await write(600, now)).status).toBe("resurrected");
    // A stored time from the future does not shield the row from the delete.
    await prisma.measurement.updateMany({
      where: { userId: user.id },
      data: { statsComputedAt: new Date(AHEAD) },
    });
    expect(await remove(T3)).toBe(1);
  });
});

describe("a total sent again unchanged", () => {
  it.each([
    ["STEPS_COUNT_TOTAL", [1000, 500]],
    ["HYDRATION_VOLUME_TOTAL", [1, 0.5]],
  ] as const)(
    "%s keeps out what was computed before the confirmation",
    async (metric, [full, old]) => {
      const { user, auth } = await phone();
      expect(await total(auth, metric, full, T1)).toBe("inserted");
      const before = {
        rows: await prisma.measurement.findMany({
          where: { userId: user.id },
          select: { id: true, value: true, syncVersion: true, updatedAt: true },
        }),
        days: await prisma.nutrientIntakeDay.findMany({
          where: { userId: user.id },
          select: { nutrient: true, amount: true, updatedAt: true },
        }),
      };
      expect(await total(auth, metric, full, T3)).toBe("unchanged");
      // Nothing a device or a rollup would pick up.
      expect({
        rows: await prisma.measurement.findMany({
          where: { userId: user.id },
          select: { id: true, value: true, syncVersion: true, updatedAt: true },
        }),
        days: await prisma.nutrientIntakeDay.findMany({
          where: { userId: user.id },
          select: { nutrient: true, amount: true, updatedAt: true },
        }),
      }).toEqual(before);
      expect(await total(auth, metric, old, T2)).toBe("stale");
      // A confirmation from before does not take the time back.
      expect(await total(auth, metric, full, T1)).toBe("stale");
      expect(await total(auth, metric, old, T2)).toBe("stale");
      expect(await total(auth, metric, old, T4)).toBe("updated");
    },
  );

  it("in the shared writer, one entry and a batch", async () => {
    const { user } = await person();
    const other = {
      externalId: `${stepsId}-b`,
      measuredAt: new Date("2026-12-18T12:00:00.000Z"),
    };
    const rows = () =>
      prisma.measurement.findMany({
        where: { userId: user.id },
        orderBy: { measuredAt: "asc" },
        select: { value: true, syncVersion: true, updatedAt: true },
      });
    await prisma.$transaction((tx) =>
      reconcileExternalMeasurements(tx, [
        steps(user.id, 1000, T1),
        steps(user.id, 1000, T1, other),
      ]),
    );
    const before = await rows();
    const confirmed = await prisma.$transaction(async (tx) => [
      await reconcileExternalMeasurement(tx, steps(user.id, 1000, T3)),
      ...(await reconcileExternalMeasurements(tx, [
        steps(user.id, 1000, T3, other),
      ])),
    ]);
    expect(confirmed).toEqual([
      expect.objectContaining({ status: "duplicate", unchanged: true }),
      expect.objectContaining({ status: "duplicate", unchanged: true }),
    ]);
    expect(await rows()).toEqual(before);
    const late = await prisma.$transaction((tx) =>
      reconcileExternalMeasurements(tx, [
        steps(user.id, 500, T2),
        steps(user.id, 500, T2, other),
      ]),
    );
    expect(late).toEqual([
      expect.objectContaining({ stale: true }),
      expect.objectContaining({ stale: true }),
    ]);
  });
});

describe("an emptied water day", () => {
  it("keeps out the water computed before it was found empty", async () => {
    const { user, auth } = await phone();
    const send = (litres: number, at?: string, replaces?: number | null) =>
      total(auth, "HYDRATION_VOLUME_TOTAL", litres, at, replaces);
    await send(1, T1);
    expect(await send(0, T3, 1)).toBe("updated");
    expect(await water(user.id)).toBeNull();
    expect(await send(1, T2)).toBe("stale");
    expect(await water(user.id)).toBeNull();
    // Found empty again later: that time counts.
    expect(await send(0, T4, 1)).toBe("unchanged");
    expect(await send(1, "2026-12-20T10:30:00.000Z")).toBe("stale");
    // Water drunk and counted after that is stored, and so is a total from
    // an app that names no time.
    expect(await send(0.8, "2026-12-20T12:00:00.000Z")).toBe("inserted");
    expect(await send(0)).toBe("updated");
    expect(await send(0.9)).toBe("inserted");
    expect(await water(user.id)).toBe(900);
  });
});

describe("an emptied step day", () => {
  it("takes the later time when it is found empty again", async () => {
    const { auth } = await phone();
    const send = (count: number, at: string, replaces?: number | null) =>
      total(auth, "STEPS_COUNT_TOTAL", count, at, replaces);
    await send(1000, T1);
    expect(await send(0, T2, 1000)).toBe("updated");
    expect(await send(0, T4, 1000)).toBe("unchanged");
    expect(await send(1000, T3)).toBe("stale");
    expect(await send(800, "2026-12-20T12:00:00.000Z")).toBe("updated");
  });
});

describe("a refused total beside a tombstone", () => {
  const at = (iso: string) => new Date(iso);
  async function tombstoneAndLive(userId: string) {
    const base = {
      userId,
      type: "ACTIVITY_STEPS" as const,
      source: "APPLE_HEALTH" as const,
      unit: "steps",
      value: 4000,
    };
    await prisma.measurement.create({
      data: {
        ...base,
        externalId: stepsId,
        measuredAt: at("2026-12-19T00:00:00.000Z"),
        aggregationProvenance: "HEALTHKIT_STATISTICS",
        statsComputedAt: at(T3),
        deletedAt: at(T3),
        appleHealthDeletedAt: at(T3),
      },
    });
    return prisma.measurement.create({
      data: {
        ...base,
        externalId: "live-neighbour",
        measuredAt: at("2026-12-19T12:00:00.000Z"),
      },
    });
  }

  it.each([
    ["computed earlier", {}],
    [
      "from a weaker source",
      { aggregationProvenance: "EXPORT_XML_SOURCE_MAX" as const },
    ],
  ])("%s leaves the live row alone", async (_, over) => {
    const { user } = await person();
    const live = await tombstoneAndLive(user.id);
    const verdict = await prisma.$transaction((tx) =>
      reconcileExternalMeasurement(tx, steps(user.id, 5000, T1, over)),
    );
    expect(verdict.status).toBe("duplicate");
    expect(verdict).not.toHaveProperty("retiredCollisionId");
    expect(
      await prisma.measurement.findUniqueOrThrow({ where: { id: live.id } }),
    ).toMatchObject({ deletedAt: null, externalId: "live-neighbour" });
  });
});

describe("a restored tombstone that does not say who deleted it", () => {
  it("is the person's where the audit log names the meal", async () => {
    const { user } = await person();
    const named = "meal-named-in-the-log";
    await prisma.auditLog.create({
      data: {
        userId: user.id,
        action: "nutrition.meals.delete",
        details: JSON.stringify({ mealId: named, source: "APPLE_HEALTH" }),
      },
    });
    const meal = (id: string, over: Record<string, unknown> = {}) => ({
      id,
      occurredAt: T1,
      endedAt: null,
      name: "Soup",
      mealType: "lunch",
      source: "APPLE_HEALTH",
      sourceApp: null,
      externalId: `ext-${id}`,
      nutrients: { energy: 100 },
      deletedAt: T2,
      createdAt: T1,
      updatedAt: T2,
      ...over,
    });
    await prisma.$transaction((tx) =>
      restoreMealEntries({
        tx,
        ownerId: user.id,
        payload: {
          mealImportKeys: [],
          mealEntries: [
            meal(named),
            meal("not-in-the-log"),
            meal("source-deleted", { sourceDeletedAt: T2 }),
            meal("live", { deletedAt: null }),
          ],
        },
        skips: { total: 0, reasons: {} },
      } as unknown as Parameters<typeof restoreMealEntries>[0]),
    );
    const rows = await prisma.mealEntry.findMany({
      where: { userId: user.id },
      select: { id: true, deletedByPersonAt: true },
      orderBy: { id: "asc" },
    });
    expect(rows).toEqual([
      { id: "live", deletedByPersonAt: null },
      { id: named, deletedByPersonAt: new Date(T2) },
      { id: "not-in-the-log", deletedByPersonAt: null },
      { id: "source-deleted", deletedByPersonAt: null },
    ]);
  });
});
