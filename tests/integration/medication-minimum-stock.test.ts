/**
 * A minimum stock the person sets per medication (#2248), through the shipped
 * routes and the daily low-stock pass against a real Postgres:
 *
 *  - fewer doses than the minimum: the medication reads `belowMinimumStock`
 *    on the list and the detail until it is refilled, and one notification
 *    goes out per refill, however long the stock stays low and also when the
 *    refill does not reach the minimum;
 *  - it replaces the built-in floor of an as-needed medication and stands
 *    beside the days rule of a scheduled one. A notification for the minimum
 *    does not take the place of the later one that names the dates, so there
 *    are at most two per refill;
 *  - only stock that is added starts over: a new pack or a count corrected
 *    upwards, not a lower count, an undone dose or a restored backup;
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
import { DELETE as removeIntake } from "@/app/api/medications/[id]/intake/[eventId]/route";
import { PATCH as correctPack } from "@/app/api/medications/[id]/inventory/[itemId]/route";
import { POST as registerPack } from "@/app/api/medications/[id]/inventory/route";
import {
  GET as listMedications,
  POST as createMedication,
} from "@/app/api/medications/route";
import { sessionCookieName } from "@/lib/auth/session-cookie";
import { encrypt } from "@/lib/crypto";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { MEDICATION_LOW_STOCK_LOCAL_HOUR } from "@/lib/jobs/medication-low-stock-queue";
import { runMedicationLowStockTick } from "@/lib/jobs/medication-low-stock";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { cookieJar } from "./mock-next-headers";
import { POST as restoreBackup } from "./restore-job-driver";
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

async function pack(
  id: string,
  unitsTotal: number,
  as: { auth: RouteAuth; headers?: Record<string, string> } = { auth },
) {
  const res = await callRoute<{ id: string }>(registerPack, {
    method: "POST",
    route: "/api/medications/{id}/inventory",
    params: { id },
    body: { unitsTotal },
    ...as,
  });
  expect(res.status).toBe(201);
  // Entered yesterday, so that the doses below draw from it at midnight too.
  await prisma.medicationInventoryItem.updateMany({
    where: { medicationId: id },
    data: { createdAt: new Date(Date.now() - 86_400_000) },
  });
  return res.data.id;
}

async function correct(
  id: string,
  itemId: string,
  body: Record<string, unknown>,
) {
  const res = await callRoute(correctPack, {
    method: "PATCH",
    route: "/api/medications/{id}/inventory/{itemId}",
    params: { id, itemId },
    body,
    auth,
  });
  expect(res.status).toBe(200);
}

let taken = 0;
/** One dose; each two minutes before the last, or it reads as a double tap. */
async function take(id: string) {
  taken += 1;
  const res = await callRoute<{ id: string }>(recordIntake, {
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
  return res.data.id;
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
  // The pass speaks to a person at one hour of their day; the account is UTC.
  const at = new Date(Date.now() + day * 86_400_000);
  at.setUTCHours(MEDICATION_LOW_STOCK_LOCAL_HOUR, 0, 0, 0);
  await runMedicationLowStockTick(prisma, at, {
    dispatch: async (event) => {
      sent.push({
        message: event.message,
        german: event.renderForRecipient!("de").message,
      });
      return { dispatched: true } as never;
    },
  });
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

  it("on a schedule: warns with weeks left, and once more with the dates when the days run out", async () => {
    const { data: med } = await create({ ...DAILY, minimumStockDoses: 40 });
    await pack(med.id, 39);
    expect((await standing(med.id)).belowMinimumStock).toBe(true);
    const early = await dailyPass();
    expect(early).toHaveLength(1);
    expect(early[0].message).toContain("below your minimum of 40");
    expect(await dailyPass()).toEqual([]);
    // Now the days rule applies too, and says when to reorder.
    await prisma.medicationInventoryItem.updateMany({
      where: { medicationId: med.id },
      data: { unitsRemaining: 5 },
    });
    const late = await dailyPass();
    expect(late).toHaveLength(1);
    expect(late[0].message).toContain("Reorder by");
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

  it.each([
    ["as needed", AS_NEEDED],
    ["on a schedule", DAILY],
  ])(
    "%s: refilled but still below the minimum, it is told once per refill",
    async (_kind, body) => {
      const { data: med } = await create({ ...body, minimumStockDoses: 60 });
      await pack(med.id, 20);
      expect(await dailyPass()).toHaveLength(1);
      expect(await dailyPass()).toEqual([]);
      for (let refill = 0; refill < 2; refill += 1) {
        await pack(med.id, 15);
        expect((await standing(med.id)).belowMinimumStock).toBe(true);
        const sent = await dailyPass();
        expect(sent).toHaveLength(1);
        expect(sent[0].message).toContain("below your minimum of 60");
        expect(await dailyPass()).toEqual([]);
        await take(med.id);
        expect(await dailyPass()).toEqual([]);
      }
    },
  );

  // One dose a day, and a pack of 30 whenever 5 are left (days 24, 54, 84 and
  // 114, after the pass). A plan warns at 11 days.
  it.each([
    ["on a schedule", null, DAILY, { reorder: [18, 48, 78, 108], minimum: [] }],
    [
      "on a schedule",
      20,
      DAILY,
      { reorder: [18, 48, 78, 108], minimum: [10, 40, 70, 100] },
    ],
    [
      "on a schedule",
      40,
      DAILY,
      { reorder: [18, 48, 78, 108], minimum: [0, 25, 55, 85, 115] },
    ],
    ["as needed", null, AS_NEEDED, { reorder: [], minimum: [] }],
    ["as needed", 20, AS_NEEDED, { reorder: [], minimum: [10, 40, 70, 100] }],
    [
      "as needed",
      40,
      AS_NEEDED,
      { reorder: [], minimum: [0, 25, 55, 85, 115] },
    ],
  ] as const)(
    "%s over 120 days with a minimum of %s",
    async (_kind, minimumStockDoses, body, expected) => {
      const { data: med } = await create({ ...body, minimumStockDoses });
      let open = await pack(med.id, 30);
      let left = 30;
      const sentOn = { reorder: [] as number[], minimum: [] as number[] };
      for (let at = 0; at < 120; at += 1) {
        left -= 1;
        await prisma.medicationInventoryItem.update({
          where: { id: open },
          data: { unitsRemaining: left },
        });
        for (const { message } of await dailyPass()) {
          if (message.includes("Reorder by")) sentOn.reorder.push(at);
          else if (message.includes("your minimum")) sentOn.minimum.push(at);
          else throw new Error(`unexpected: ${message}`);
        }
        if (left === 5) {
          // The rest goes into the new pack's count, so one row is enough.
          await prisma.medicationInventoryItem.delete({ where: { id: open } });
          open = await pack(med.id, 35);
          left = 35;
        }
      }
      expect(sentOn).toEqual(expected);
    },
  );

  it("without a minimum a small pack that leaves it low sends nothing again", async () => {
    for (const body of [AS_NEEDED, DAILY]) {
      const { data: med } = await create(body);
      await pack(med.id, 1);
      expect(await dailyPass()).toHaveLength(1);
      await pack(med.id, 1);
      expect(await dailyPass()).toEqual([]);
    }
  });

  it("a count corrected upwards is a refill, other corrections are not", async () => {
    const { data: med } = await create({ ...AS_NEEDED, minimumStockDoses: 40 });
    const item = await pack(med.id, 30);
    expect(await dailyPass()).toHaveLength(1);

    await correct(med.id, item, { unitsRemaining: 10 });
    expect(await dailyPass()).toEqual([]);
    await correct(med.id, item, { unitsRemaining: 10, notes: "bathroom" });
    expect(await dailyPass()).toEqual([]);

    await correct(med.id, item, { unitsRemaining: 25 });
    expect(await dailyPass()).toHaveLength(1);
    expect(await dailyPass()).toEqual([]);
    await correct(med.id, item, { markAsUsedUp: true });
    expect(await dailyPass()).toEqual([]);
  });

  it("an undone dose is not a refill", async () => {
    const { data: med } = await create({ ...AS_NEEDED, minimumStockDoses: 40 });
    await pack(med.id, 30);
    const eventId = await take(med.id);
    expect(await dailyPass()).toHaveLength(1);
    const undone = await callRoute(removeIntake, {
      method: "DELETE",
      route: "/api/medications/{id}/intake/{eventId}",
      params: { id: med.id, eventId },
      auth,
    });
    expect(undone.status).toBe(200);
    expect((await standing(med.id)).stockDosesRemaining).toBe(30);
    expect(await dailyPass()).toEqual([]);
  });

  it("a pack entered by whoever manages the record is a refill", async () => {
    const { data: med } = await create({ ...AS_NEEDED, minimumStockDoses: 40 });
    await pack(med.id, 10);
    expect(await dailyPass()).toHaveLength(1);
    await pack(med.id, 10, await delegateOf(prisma, owner, "MANAGE"));
    expect(await dailyPass()).toHaveLength(1);
    expect(await dailyPass()).toEqual([]);
  });

  it.each(["disaster-recovery", "portable-export"] as const)(
    "a restored %s backup sends nothing, the next pack does",
    async (purpose) => {
      await prisma.user.update({
        where: { id: owner.id },
        data: { role: "ADMIN" },
      });
      const { data: med } = await create({
        ...AS_NEEDED,
        minimumStockDoses: 40,
      });
      await pack(med.id, 10);
      expect(await dailyPass()).toHaveLength(1);

      const { payload } = await buildFullBackupPayload(prisma, owner.id, {
        purpose,
      });
      const backup = await prisma.dataBackup.create({
        data: {
          userId: owner.id,
          type: "MINIMUM_STOCK_RESTORE",
          data: encrypt(JSON.stringify(payload)),
        },
      });
      if (auth.kind !== "session") throw new Error("a session is needed");
      cookieJar.set(sessionCookieName(), auth.cookie);
      const res = await restoreBackup(
        new Request(`http://localhost/api/admin/backups/${backup.id}/restore`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ confirm: "RESTORE" }),
        }) as never,
        { params: Promise.resolve({ id: backup.id }) },
      );
      cookieJar.clear();
      expect(res.status).toBe(200);

      const restored = await prisma.medication.findFirstOrThrow({
        where: { userId: owner.id },
      });
      expect(restored.minimumStockDoses).toBe(40);
      expect(await dailyPass()).toEqual([]);
      await prisma.session.deleteMany({ where: { userId: owner.id } });
      auth = await makeSession(owner);
      await pack(restored.id, 10);
      expect(await dailyPass()).toHaveLength(1);
    },
  );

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
