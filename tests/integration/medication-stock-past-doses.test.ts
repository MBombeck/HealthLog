/**
 * A dose from before a pack was registered takes nothing from it
 * (`inventory/draw.ts`), whichever way the dose arrives, through the shipped
 * routes and the import worker against real Postgres.
 *
 * The pack's count is what was there the day it was registered, so doses of
 * earlier days are not in it. They leave the count alone, open no pen, and
 * give nothing back when they are deleted.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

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

const USER = "user-stock-past";
const DAY_MS = 86_400_000;
const TODAY = Math.floor(Date.now() / DAY_MS) * DAY_MS;
/** Midnight UTC `n` days ago plus eight hours. */
const daysAgo = (n: number) => new Date(TODAY - n * DAY_MS + 8 * 3_600_000);
const prisma = () => getPrismaClient();

beforeEach(async () => {
  await truncateAllTables(prisma());
  cookieJar.clear();
  headerJar.clear();
  await prisma().user.create({
    data: {
      id: USER,
      username: USER,
      email: `${USER}@example.test`,
      timezone: "UTC",
    },
  });
  const session = await prisma().session.create({
    data: { userId: USER, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
});

function request(url: string, method: string, body?: unknown): NextRequest {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

async function mirroredMedication(): Promise<string> {
  const med = await prisma().medication.create({
    data: {
      userId: USER,
      name: "Semaglutide",
      dose: "1 mg",
      externalSource: "APPLE_HEALTH",
      externalId: "hk-concept",
      createdAt: daysAgo(400),
      schedules: {
        create: [
          { windowStart: "08:00", windowEnd: "10:00", timesOfDay: ["08:00"] },
        ],
      },
    },
    select: { id: true },
  });
  return med.id;
}

/** Registered today, the way the supply tab does it. */
async function registerPen(medicationId: string, unitsTotal = 10) {
  const { POST } = await import("@/app/api/medications/[id]/inventory/route");
  const res = await POST(
    request(`/api/medications/${medicationId}/inventory`, "POST", {
      unitsTotal,
      containerType: "PEN",
    }),
    { params: Promise.resolve({ id: medicationId }) },
  );
  expect(res.status).toBe(201);
}

async function pen(medicationId: string) {
  const item = await prisma().medicationInventoryItem.findFirstOrThrow({
    where: { medicationId },
    orderBy: { createdAt: "desc" },
  });
  return {
    state: item.state,
    unitsRemaining: Number(item.unitsRemaining),
    firstUseAt: item.firstUseAt,
    expiresAt: item.expiresAt,
  };
}
const UNTOUCHED = {
  state: "ACTIVE",
  unitsRemaining: 10,
  firstUseAt: null,
  expiresAt: null,
};

async function sendFromHealth(
  medicationId: string,
  doses: Array<{ externalId: string; takenAt: Date }>,
) {
  const { POST } = await import("@/app/api/medications/intake/bulk/route");
  const res = await POST(
    request("/api/medications/intake/bulk", "POST", {
      entries: doses.map((dose) => ({
        medicationId,
        source: "APPLE_HEALTH",
        externalId: dose.externalId,
        scheduledFor: dose.takenAt.toISOString(),
        takenAt: dose.takenAt.toISOString(),
      })),
    }),
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as { data: { inserted: number } };
  expect(body.data.inserted).toBe(doses.length);
}

async function deleteInHealth(externalIds: string[]) {
  const { DELETE } =
    await import("@/app/api/medications/intake/by-external-ids/route");
  const res = await DELETE(
    request("/api/medications/intake/by-external-ids", "DELETE", {
      externalIds,
    }),
  );
  expect(res.status).toBe(200);
}

describe("doses from before the pack was registered", () => {
  it("from Apple Health leave the pen unopened and full", async () => {
    const med = await mirroredMedication();
    await registerPen(med);
    const history = [300, 200, 60, 40, 2, 1].map((n) => ({
      externalId: `hk-${n}`,
      takenAt: daysAgo(n),
    }));
    await sendFromHealth(med, history);
    expect(await pen(med)).toEqual(UNTOUCHED);
  });

  it("give nothing back when they are deleted", async () => {
    const med = await mirroredMedication();
    await registerPen(med);
    await sendFromHealth(med, [
      { externalId: "hk-old", takenAt: daysAgo(3) },
      { externalId: "hk-older", takenAt: daysAgo(4) },
    ]);
    // The person counts six.
    await prisma().medicationInventoryItem.updateMany({
      where: { medicationId: med },
      data: { unitsRemaining: 6 },
    });

    await deleteInHealth(["hk-old"]);
    const own = await prisma().medicationIntakeEvent.findFirstOrThrow({
      where: { medicationId: med, externalId: "hk-older" },
    });
    const { DELETE } =
      await import("@/app/api/medications/[id]/intake/[eventId]/route");
    const res = await DELETE(
      request(`/api/medications/${med}/intake/${own.id}`, "DELETE"),
      { params: Promise.resolve({ id: med, eventId: own.id }) },
    );
    expect(res.status).toBeLessThan(300);

    expect((await pen(med)).unitsRemaining).toBe(6);
  });

  it("logged over a range on the web take nothing, and the preview says so", async () => {
    const med = await mirroredMedication();
    await registerPen(med);
    const route =
      await import("@/app/api/medications/[id]/intake/backfill/route");
    const day = (n: number) => daysAgo(n).toISOString().slice(0, 10);
    const params = { params: Promise.resolve({ id: med }) };

    const preview = await route.GET(
      request(
        `/api/medications/${med}/intake/backfill?from=${day(4)}&to=${day(2)}`,
        "GET",
      ),
      params,
    );
    expect(preview.status).toBe(200);
    expect(
      ((await preview.json()) as { data: { stockUnits: number | null } }).data
        .stockUnits,
    ).toBeNull();

    const res = await route.POST(
      request(`/api/medications/${med}/intake/backfill`, "POST", {
        from: day(4),
        to: day(2),
      }),
      params,
    );
    expect(res.status).toBeLessThan(300);
    expect(
      await prisma().medicationIntakeEvent.count({
        where: { medicationId: med, takenAt: { not: null } },
      }),
    ).toBe(3);
    expect(await pen(med)).toEqual(UNTOUCHED);
  });

  it("draw on the pack that was there, not on the newer one", async () => {
    const med = await mirroredMedication();
    await prisma().medicationInventoryItem.create({
      data: {
        userId: USER,
        medicationId: med,
        containerType: "PEN",
        unitsTotal: 1,
        unitsRemaining: 1,
        createdAt: daysAgo(10),
      },
    });
    await registerPen(med);
    await sendFromHealth(med, [
      { externalId: "hk-5", takenAt: daysAgo(5) },
      { externalId: "hk-4", takenAt: daysAgo(4) },
    ]);
    const older = await prisma().medicationInventoryItem.findFirstOrThrow({
      where: { medicationId: med, unitsTotal: 1 },
    });
    expect(Number(older.unitsRemaining)).toBe(0);
    expect(await pen(med)).toEqual(UNTOUCHED);
  });
});

describe("a dose of the day the pack was registered", () => {
  it("counts, also when its time is earlier that day", async () => {
    const med = await mirroredMedication();
    await registerPen(med);
    const startOfToday = new Date(TODAY + 60_000);
    await sendFromHealth(med, [
      { externalId: "hk-today", takenAt: startOfToday },
    ]);
    expect(await pen(med)).toMatchObject({
      state: "IN_USE",
      unitsRemaining: 9,
      firstUseAt: startOfToday,
    });
    // And comes back when the dose goes.
    await deleteInHealth(["hk-today"]);
    expect((await pen(med)).unitsRemaining).toBe(10);
  });
});
