/**
 * Whether a record takes blood-pressure medication: one statement, and the
 * same legend below the target band before and after a first low reading.
 */
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { takesBpMedication } from "@/lib/medications/bp-medication";

import { cookieJar } from "./mock-next-headers";
import { countStatements } from "./query-counter";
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

const prisma = getPrismaClient();
const USER = "bp-check";
const ZONE = "Europe/Berlin";
const NOW = new Date("2026-06-10T10:00:00.000Z");

const addUser = (id: string) =>
  prisma.user.create({
    data: {
      id,
      username: id,
      timezone: ZONE,
      dateOfBirth: new Date("1980-01-01T00:00:00.000Z"),
    },
  });
const add = (data: Record<string, unknown>) =>
  prisma.medication.create({
    data: { userId: USER, name: "Mittel", dose: "1", ...data } as never,
  });

/** The band below the target, as the dashboard and the targets page get it. */
async function servedLegend(id: string, sys: number, dia: number) {
  for (const [type, value] of [
    ["BLOOD_PRESSURE_SYS", sys],
    ["BLOOD_PRESSURE_DIA", dia],
  ] as const) {
    await prisma.measurement.create({
      data: {
        userId: id,
        type,
        value,
        unit: "mmHg",
        source: "MANUAL",
        measuredAt: new Date(Date.now() - 3_600_000),
      },
    });
  }
  const { createSession } = await import("@/lib/auth/session");
  cookieJar.clear();
  await createSession(id, false);
  const snapshot = await import("@/app/api/dashboard/snapshot/route");
  const targets = await import("@/app/api/insights/targets/route");
  const read = async (
    get: (request: NextRequest) => Promise<Response>,
    path: string,
  ) => {
    const response = await get(new NextRequest(`http://localhost${path}`));
    expect(response.status).toBe(200);
    return (await response.json()).data;
  };
  const { targetBands } = await read(
    snapshot.GET as never,
    "/api/dashboard/snapshot",
  );
  const card = (
    await read(targets.GET as never, "/api/insights/targets")
  ).targets.find((t: { type: string }) => t.type === "BLOOD_PRESSURE");
  return {
    sys: targetBands.bpSysRange,
    dia: targetBands.bpDiaRange,
    card: { range: card.range, unremarkableMin: card.unremarkableMin },
  };
}

describe("the blood-pressure medication check", () => {
  beforeEach(async () => {
    await truncateAllTables(prisma);
    await addUser(USER);
  });
  afterAll(() => truncateAllTables(prisma));

  it("gives the same neutral legend with and without a low reading", async () => {
    await addUser("bp-low");
    await addUser("bp-treated");
    await prisma.medication.create({
      data: { userId: "bp-treated", name: "Ramipril", dose: "1" },
    });
    const without = await servedLegend(USER, 124, 76);
    expect(without.sys).toMatchObject({ orangeMin: 90, unremarkableMin: 90 });
    expect(without.dia).toMatchObject({ orangeMin: 60, unremarkableMin: 60 });
    expect(without.card.unremarkableMin).toBe(90);
    expect(await servedLegend("bp-low", 108, 66)).toEqual(without);

    const treated = await servedLegend("bp-treated", 124, 76);
    expect(treated.sys.unremarkableMin).toBeUndefined();
    expect(treated.card.unremarkableMin).toBeUndefined();
  });

  it("knows one by its name, its ATC code and its category, in one statement", async () => {
    await add({ name: "Vitamin D" });
    expect(await takesBpMedication(USER, ZONE, NOW)).toBe(false);
    for (const data of [
      { name: "Ramipril" },
      { atcCode: "C09AA05" },
      { categoryAssignment: { create: { category: "BLOOD_PRESSURE" } } },
    ]) {
      const { id } = await add(data);
      const { result, count } = await countStatements(() =>
        takesBpMedication(USER, ZONE, NOW),
      );
      expect(result, JSON.stringify(data)).toBe(true);
      expect(count).toBe(1);
      await prisma.medication.delete({ where: { id } });
    }
  });

  it("leaves out one that is switched off, over or someone else's", async () => {
    await addUser("other");
    await add({ name: "Ramipril", userId: "other" });
    await add({ name: "Ramipril", active: false });
    await add({ name: "Ramipril", endsOn: new Date("2026-06-09") });
    await add({ name: "Ramipril", endedAt: new Date(NOW.getTime() - 1000) });
    expect(await takesBpMedication(USER, ZONE, NOW)).toBe(false);
    // The last day of a course still counts.
    await add({ name: "Ramipril", endsOn: new Date("2026-06-10") });
    expect(await takesBpMedication(USER, ZONE, NOW)).toBe(true);
  });
});
