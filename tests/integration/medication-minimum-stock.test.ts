/**
 * A minimum stock the person sets per medication (#2248), through the shipped
 * routes and the daily low-stock pass against a real Postgres:
 *
 *  - fewer doses than the minimum: the medication reads `belowMinimumStock`
 *    on the list and the detail until it is refilled, and one notification
 *    goes out per refill, however long the stock stays low;
 *  - it replaces the built-in floor of an as-needed medication and stands
 *    beside the days rule of a scheduled one, without a second notification;
 *  - without a minimum nothing changes;
 *  - a paused medication, or one kept as a record, is not watched;
 *  - a client that does not know the field leaves it alone.
 *
 * `callRoute` checks every answer against the published contract.
 */
import { beforeEach, describe, expect, it } from "vitest";

import {
  GET as readMedication,
  PUT as updateMedication,
} from "@/app/api/medications/[id]/route";
import { POST as recordIntake } from "@/app/api/medications/[id]/intake/route";
import { POST as registerPack } from "@/app/api/medications/[id]/inventory/route";
import {
  GET as listMedications,
  POST as createMedication,
} from "@/app/api/medications/route";
import { runMedicationLowStockTick } from "@/lib/jobs/medication-low-stock";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { delegateOf } from "./routes/parity/medication-state";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();

type Wire = {
  id: string;
  minimumStockDoses: number | null;
  belowMinimumStock: boolean;
  stockDosesRemaining: number | null;
};

let owner: Awaited<ReturnType<typeof makeUser>>;
let auth: RouteAuth;

beforeEach(async () => {
  await truncateAllTables(prisma);
  taken = 0;
  owner = await makeUser({ timezone: "UTC", locale: "en" });
  auth = await makeSession(owner);
});

const AS_NEEDED = { name: "Sumatriptan", dose: "50 mg", asNeeded: true };
const DAILY = {
  name: "Ramipril",
  dose: "5 mg",
  schedules: [{ windowStart: "07:00", windowEnd: "08:00" }],
};

async function create(body: Record<string, unknown>) {
  return callRoute<Wire>(createMedication, {
    method: "POST",
    route: "/api/medications",
    body,
    auth,
  });
}

async function put(
  id: string,
  body: Record<string, unknown>,
  as: { auth: RouteAuth; headers?: Record<string, string> } = { auth },
) {
  return callRoute<Wire>(updateMedication, {
    method: "PUT",
    route: "/api/medications/{id}",
    params: { id },
    body,
    ...as,
  });
}

async function pack(id: string, unitsTotal: number) {
  const res = await callRoute(registerPack, {
    method: "POST",
    route: "/api/medications/{id}/inventory",
    params: { id },
    body: { unitsTotal },
    auth,
  });
  expect(res.status).toBe(201);
  // Entered yesterday, so that the doses below draw from it at midnight too.
  await prisma.medicationInventoryItem.updateMany({
    where: { medicationId: id },
    data: { createdAt: new Date(Date.now() - 86_400_000) },
  });
}

let taken = 0;
/** One dose; each two minutes before the last, or it reads as a double tap. */
async function take(id: string) {
  taken += 1;
  const res = await callRoute(recordIntake, {
    method: "POST",
    route: "/api/medications/{id}/intake",
    params: { id },
    body: {
      extraDose: true,
      takenAt: new Date(Date.now() - taken * 120_000).toISOString(),
    },
    auth,
  });
  expect(res.status).toBe(201);
}

/** What the list and the detail say; they have to agree. */
async function standing(id: string) {
  const list = await callRoute<Wire[]>(listMedications, {
    method: "GET",
    route: "/api/medications",
    auth,
  });
  const detail = await callRoute<Wire>(readMedication, {
    method: "GET",
    route: "/api/medications/{id}",
    params: { id },
    auth,
  });
  const pick = ({
    minimumStockDoses,
    belowMinimumStock,
    stockDosesRemaining,
  }: Wire) => ({ minimumStockDoses, belowMinimumStock, stockDosesRemaining });
  const row = pick(list.data.find((m) => m.id === id)!);
  expect(pick(detail.data)).toEqual(row);
  return row;
}

let day = 0;
/** One daily pass, a day after the last; answers what it sent. */
async function dailyPass() {
  day += 1;
  const sent: Array<{ message: string; german: string }> = [];
  await runMedicationLowStockTick(
    prisma,
    new Date(Date.now() + day * 86_400_000),
    {
      dispatch: async (event) => {
        sent.push({
          message: event.message,
          german: event.renderForRecipient!("de").message,
        });
        return { dispatched: true } as never;
      },
    },
  );
  return sent;
}

describe("a medication's own minimum stock", () => {
  it("as needed: one notification, and a notice that stands until refilled", async () => {
    const { data: med } = await create({ ...AS_NEEDED, minimumStockDoses: 6 });
    expect(med.minimumStockDoses).toBe(6);
    await pack(med.id, 7);

    await take(med.id);
    // Exactly the minimum is enough.
    expect(await standing(med.id)).toEqual({
      minimumStockDoses: 6,
      belowMinimumStock: false,
      stockDosesRemaining: 6,
    });
    expect(await dailyPass()).toEqual([]);

    await take(med.id);
    expect((await standing(med.id)).belowMinimumStock).toBe(true);
    const sent = await dailyPass();
    expect(sent).toHaveLength(1);
    expect(sent[0].message).toBe(
      "Sumatriptan: 5 doses left, below your minimum of 6.",
    );
    expect(sent[0].german).toContain("Mindestmenge");

    // Neither the days nor further doses, through the built-in floor of two
    // as well, send another one. The notice stands.
    for (let doses = 0; doses < 5; doses += 1) {
      expect(await dailyPass()).toEqual([]);
      await take(med.id);
    }
    expect(await dailyPass()).toEqual([]);
    expect(await standing(med.id)).toMatchObject({
      belowMinimumStock: true,
      stockDosesRemaining: 0,
    });

    await pack(med.id, 6);
    expect((await standing(med.id)).belowMinimumStock).toBe(false);
    expect(await dailyPass()).toEqual([]);
    await take(med.id);
    expect(await dailyPass()).toHaveLength(1);
  });

  it("without one nothing changes: two doses warn once, no notice", async () => {
    const { data: med } = await create(AS_NEEDED);
    await pack(med.id, 3);
    expect(await dailyPass()).toEqual([]);
    await take(med.id);
    expect(await dailyPass()).toEqual([
      expect.objectContaining({
        message:
          "Sumatriptan: only 2 units left. Reorder before you need the next dose.",
      }),
    ]);
    expect(await standing(med.id)).toEqual({
      minimumStockDoses: null,
      belowMinimumStock: false,
      stockDosesRemaining: 2,
    });
  });

  it("replaces the built-in floor, below it as well", async () => {
    const { data: med } = await create({ ...AS_NEEDED, minimumStockDoses: 1 });
    await pack(med.id, 2);
    expect(await dailyPass()).toEqual([]);
    await take(med.id);
    expect(await dailyPass()).toEqual([]);
    await take(med.id);
    expect(await dailyPass()).toHaveLength(1);
  });

  it("on a schedule: warns with weeks left, and not again when the days run out", async () => {
    const { data: med } = await create({ ...DAILY, minimumStockDoses: 40 });
    await pack(med.id, 39);
    expect((await standing(med.id)).belowMinimumStock).toBe(true);
    expect(await dailyPass()).toHaveLength(1);
    // Now the days rule applies too: the same errand, already told.
    await prisma.medicationInventoryItem.updateMany({
      where: { medicationId: med.id },
      data: { unitsRemaining: 3 },
    });
    expect(await dailyPass()).toEqual([]);
  });

  it("on a schedule the days rule still warns above the minimum, with its dates", async () => {
    const { data: med } = await create({ ...DAILY, minimumStockDoses: 2 });
    await pack(med.id, 5);
    expect((await standing(med.id)).belowMinimumStock).toBe(false);
    const sent = await dailyPass();
    expect(sent).toHaveLength(1);
    expect(sent[0].message).toContain("Reorder by");
    await take(med.id);
    await take(med.id);
    await take(med.id);
    await take(med.id);
    expect((await standing(med.id)).belowMinimumStock).toBe(true);
    expect(await dailyPass()).toEqual([]);
  });

  it("gives a medication without a plan its first warning, and forgets it with the minimum", async () => {
    const med = await prisma.medication.create({
      data: { userId: owner.id, name: "Mirrored", dose: "", asNeeded: false },
    });
    await pack(med.id, 3);
    expect(await dailyPass()).toEqual([]);
    await put(med.id, { minimumStockDoses: 5 });
    expect(await dailyPass()).toHaveLength(1);
    expect(await dailyPass()).toEqual([]);

    // Removed and set again: told again.
    await put(med.id, { minimumStockDoses: null });
    expect((await standing(med.id)).belowMinimumStock).toBe(false);
    expect(await dailyPass()).toEqual([]);
    await put(med.id, { minimumStockDoses: 5 });
    expect(await dailyPass()).toHaveLength(1);
  });

  it("raising it while the notice stands sends nothing; removing it neither", async () => {
    const { data: med } = await create({ ...AS_NEEDED, minimumStockDoses: 4 });
    await pack(med.id, 2);
    expect(await dailyPass()).toHaveLength(1);
    await put(med.id, { minimumStockDoses: 10 });
    expect(await dailyPass()).toEqual([]);
    // Two doses are low by the built-in floor too, and that was told.
    await put(med.id, { minimumStockDoses: null });
    expect(await dailyPass()).toEqual([]);
  });

  it("counts doses, not units", async () => {
    const { data: med } = await create({
      ...AS_NEEDED,
      unitsPerDose: 2,
      minimumStockDoses: 3,
    });
    await pack(med.id, 6);
    expect((await standing(med.id)).belowMinimumStock).toBe(false);
    await take(med.id);
    expect(await standing(med.id)).toMatchObject({
      belowMinimumStock: true,
      stockDosesRemaining: 2,
    });
  });

  it("says nothing without a recorded pack, while paused, or kept as a record", async () => {
    const { data: med } = await create({ ...AS_NEEDED, minimumStockDoses: 5 });
    expect((await standing(med.id)).belowMinimumStock).toBe(false);
    await pack(med.id, 1);
    expect((await standing(med.id)).belowMinimumStock).toBe(true);
    for (const state of [
      { active: false },
      { pausedAt: new Date() },
      { trackIntake: false },
    ]) {
      const back = { active: true, pausedAt: null, trackIntake: true };
      await prisma.medication.update({ where: { id: med.id }, data: state });
      // The edit evicts the cached list, as a real pause does.
      await put(med.id, { dose: "50 mg" });
      expect((await standing(med.id)).belowMinimumStock).toBe(false);
      expect(await dailyPass()).toEqual([]);
      await prisma.medication.update({ where: { id: med.id }, data: back });
    }
    await put(med.id, { dose: "50 mg" });
    expect((await standing(med.id)).belowMinimumStock).toBe(true);
  });

  it("with the alert switched off nothing is sent, the notice stands", async () => {
    await prisma.user.update({
      where: { id: owner.id },
      data: { notificationPrefs: { medication: { lowStockRunwayDays: null } } },
    });
    const { data: med } = await create({ ...AS_NEEDED, minimumStockDoses: 5 });
    await pack(med.id, 1);
    expect((await standing(med.id)).belowMinimumStock).toBe(true);
    expect(await dailyPass()).toEqual([]);
  });

  it("an edit that does not name it leaves it, null clears it, other values are refused", async () => {
    const { data: med } = await create({ ...AS_NEEDED, minimumStockDoses: 5 });
    expect((await put(med.id, { name: "Renamed" })).data).toMatchObject({
      minimumStockDoses: 5,
    });
    for (const bad of [0, -1, 1.5, 1001, "5"]) {
      expect((await put(med.id, { minimumStockDoses: bad })).status).toBe(422);
      expect(
        (await create({ ...AS_NEEDED, minimumStockDoses: bad })).status,
      ).toBe(422);
    }
    expect((await standing(med.id)).minimumStockDoses).toBe(5);
    expect(
      (await put(med.id, { minimumStockDoses: null })).data.minimumStockDoses,
    ).toBeNull();
  });

  it("whoever manages the record sets it; who may only write or read does not", async () => {
    const { data: med } = await create(AS_NEEDED);
    for (const access of ["READ", "WRITE"] as const) {
      const other = await delegateOf(prisma, owner, access);
      const res = await put(med.id, { minimumStockDoses: 3 }, other);
      expect(res.status).toBe(403);
    }
    const manager = await delegateOf(prisma, owner, "MANAGE");
    const res = await put(med.id, { minimumStockDoses: 3 }, manager);
    expect(res.status).toBe(200);
    expect((await standing(med.id)).minimumStockDoses).toBe(3);
  });
});
