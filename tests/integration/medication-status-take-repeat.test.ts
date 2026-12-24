/**
 * "Taken" on a dose by its row id (`POST /api/medications/intake`), sent twice
 * or onto a dose somebody else recorded meanwhile, through the shipped routes
 * and real Postgres.
 *
 *   - The write keeps its `Idempotency-Key` on the row, like the two other
 *     ways a dose arrives. A repeat after a lost answer writes nothing and is
 *     never told `alreadyTaken`: it is the person's own tap.
 *   - A take somebody already recorded stays as it is, and the answer says so
 *     (`alreadyTaken: true`), so an undo of the second tap has nothing of its
 *     own to remove.
 *   - What the same call did before still works: a skipped, missed or
 *     automatic dose becomes taken, the injection site is added afterwards, and
 *     a dose is pinned to a slot. Stock moves exactly once.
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

const USER = "user-status-take";
const STOCK = 30;
const DAY_MS = 86_400_000;
const MIN = 60_000;
/** Yesterday, 08:00 UTC: the slot of the 08:00 schedule. */
const SLOT = new Date(
  Math.floor(Date.now() / DAY_MS) * DAY_MS - DAY_MS + 8 * 3_600_000,
);
const at = (minutes: number) => new Date(SLOT.getTime() + minutes * MIN);
const prisma = () => getPrismaClient();

let medicationId: string;
let rowId: string;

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
  const createdAt = at(-30 * 24 * 60);
  const medication = await prisma().medication.create({
    data: {
      userId: USER,
      name: "Semaglutide",
      dose: "1 mg",
      deliveryForm: "INJECTION",
      trackInjectionSites: true,
      createdAt,
      schedules: {
        create: [
          { windowStart: "08:00", windowEnd: "10:00", timesOfDay: ["08:00"] },
        ],
      },
      inventoryItems: {
        create: [
          { userId: USER, unitsTotal: STOCK, unitsRemaining: STOCK, createdAt },
        ],
      },
    },
  });
  medicationId = medication.id;
  rowId = (await openRow()).id;
});

function openRow(data: Record<string, unknown> = {}) {
  return prisma().medicationIntakeEvent.create({
    data: {
      userId: USER,
      medicationId,
      scheduledFor: SLOT,
      source: "REMINDER",
      ...data,
    },
  });
}

function request(
  url: string,
  method: string,
  body?: unknown,
  key?: string,
): NextRequest {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(key && { "idempotency-key": key }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

interface Answer {
  status: number;
  data: {
    id: string;
    takenAt: string | null;
    takenVia: string | null;
    skipped: boolean;
    syncVersion: number;
    alreadyTaken?: boolean;
    slotInstant?: string | null;
  };
}

/** The tap on a card that shows the row, as the iPhone sends it. */
async function mark(
  body: Record<string, unknown>,
  key?: string,
): Promise<Answer> {
  const { POST } = await import("@/app/api/medications/intake/route");
  const res = await POST(
    request(
      "/api/medications/intake",
      "POST",
      { intakeId: rowId, ...body },
      key,
    ),
  );
  return { status: res.status, data: (await res.json()).data };
}

const taken = (minutes: number, key?: string) =>
  mark({ status: "taken", takenAt: at(minutes).toISOString() }, key);

/** The other device: the browser records the same dose on its slot. */
async function takenElsewhere(minutes: number) {
  const { POST } = await import("@/app/api/medications/[id]/intake/route");
  const res = await POST(
    request(`/api/medications/${medicationId}/intake`, "POST", {
      scheduledFor: SLOT.toISOString(),
      takenAt: at(minutes).toISOString(),
    }),
    { params: Promise.resolve({ id: medicationId }) },
  );
  expect(res.status).toBe(201);
}

async function undo(precondition: Record<string, string>) {
  const { DELETE } =
    await import("@/app/api/medications/[id]/intake/[eventId]/route");
  const res = await DELETE(
    request(
      `/api/medications/${medicationId}/intake/${rowId}?${new URLSearchParams(precondition)}`,
      "DELETE",
    ),
    { params: Promise.resolve({ id: medicationId, eventId: rowId }) },
  );
  return res.status;
}

async function correctTime(minutes: number) {
  const { PUT } =
    await import("@/app/api/medications/[id]/intake/[eventId]/route");
  const res = await PUT(
    request(`/api/medications/${medicationId}/intake/${rowId}`, "PUT", {
      takenAt: at(minutes).toISOString(),
    }),
    { params: Promise.resolve({ id: medicationId, eventId: rowId }) },
  );
  expect(res.status).toBe(200);
}

const liveRows = () =>
  prisma().medicationIntakeEvent.findMany({
    where: { medicationId, deletedAt: null },
  });

async function unitsLeft(): Promise<number> {
  const item = await prisma().medicationInventoryItem.findFirstOrThrow({
    where: { medicationId },
  });
  return Number(item.unitsRemaining);
}

/** A day later the stored answers are gone; only the row can tell. */
const forgetStoredAnswers = () => prisma().idempotencyKey.deleteMany();

describe("a repeat of the person's own tap", () => {
  it("writes nothing and answers the first answer again", async () => {
    const first = await taken(5, "tap-key-1");
    expect(first).toMatchObject({
      status: 200,
      data: {
        alreadyTaken: false,
        takenAt: at(5).toISOString(),
        slotInstant: SLOT.toISOString(),
      },
    });
    const [stored] = await liveRows();
    expect(stored.idempotencyKey).toBe("tap-key-1");

    expect(await taken(5, "tap-key-1")).toEqual(first);
    await forgetStoredAnswers();
    expect(await taken(5, "tap-key-1")).toEqual(first);

    expect(await liveRows()).toEqual([stored]);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });

  it("keeps a time corrected in between, and is not told alreadyTaken", async () => {
    const first = await taken(5, "tap-key-1");
    await correctTime(25);

    expect(await taken(5, "tap-key-1")).toEqual(first);
    await forgetStoredAnswers();
    expect(await taken(5, "tap-key-1")).toMatchObject({
      status: 200,
      data: { alreadyTaken: false, takenAt: at(25).toISOString() },
    });

    expect(await liveRows()).toMatchObject([{ takenAt: at(25) }]);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });

  it("does not take a dose again that was corrected to skipped", async () => {
    await taken(5, "tap-key-1");
    const { PUT } =
      await import("@/app/api/medications/[id]/intake/[eventId]/route");
    await PUT(
      request(`/api/medications/${medicationId}/intake/${rowId}`, "PUT", {
        takenAt: null,
        skipped: true,
      }),
      { params: Promise.resolve({ id: medicationId, eventId: rowId }) },
    );
    await forgetStoredAnswers();

    expect(await taken(5, "tap-key-1")).toMatchObject({
      status: 200,
      data: { alreadyTaken: false, skipped: true },
    });
    expect(await liveRows()).toMatchObject([{ takenAt: null, skipped: true }]);
    expect(await unitsLeft()).toBe(STOCK);
  });

  it("finds the dose on the slot the first tap moved it to", async () => {
    // Open on an instant that is no slot: the take binds to the 08:00 dose.
    await prisma().medicationIntakeEvent.update({
      where: { id: rowId },
      data: { scheduledFor: at(-3 * 60) },
    });
    const first = await taken(5, "tap-key-1");
    expect(first.data.id).not.toBe(rowId);
    expect(first.data.slotInstant).toBe(SLOT.toISOString());

    await forgetStoredAnswers();
    expect(await taken(5, "tap-key-1")).toMatchObject({
      status: 200,
      data: {
        id: first.data.id,
        alreadyTaken: false,
        takenAt: at(5).toISOString(),
      },
    });
    expect(await liveRows()).toHaveLength(1);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });

  it("two copies in flight record one dose", async () => {
    const answers = await Promise.all([
      taken(5, "tap-key-1"),
      taken(5, "tap-key-1"),
    ]);
    // The second is answered from the first or asked to come back (409).
    for (const answer of answers) {
      expect([200, 409]).toContain(answer.status);
      if (answer.status === 200) expect(answer.data.alreadyTaken).toBe(false);
    }
    expect(await liveRows()).toMatchObject([
      { takenAt: at(5), syncVersion: 1 },
    ]);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });
});

describe("a tap on a dose somebody else recorded meanwhile", () => {
  it("leaves the take, and an undo of the tap cannot remove it", async () => {
    await takenElsewhere(5);
    const [recorded] = await liveRows();

    const answer = await taken(40, "tap-key-2");
    expect(answer).toMatchObject({
      status: 200,
      data: {
        id: recorded.id,
        alreadyTaken: true,
        takenAt: at(5).toISOString(),
        takenVia: "WEB",
        slotInstant: SLOT.toISOString(),
      },
    });
    expect(await liveRows()).toEqual([recorded]);

    expect(await undo({ expectedIdempotencyKey: "tap-key-2" })).toBe(409);
    expect(await liveRows()).toEqual([recorded]);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });

  it("leaves it for a client that sends no time and no key", async () => {
    await takenElsewhere(5);
    const [recorded] = await liveRows();
    expect(await mark({ status: "taken" })).toMatchObject({
      status: 200,
      data: { alreadyTaken: true, takenAt: at(5).toISOString() },
    });
    expect(await liveRows()).toEqual([recorded]);
  });

  it("two devices at once: one dose, one of them is told", async () => {
    const answers = await Promise.all([
      taken(5, "phone-key-1"),
      taken(7, "tablet-key-1"),
    ]);
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    expect(answers.map((a) => a.data.alreadyTaken).sort()).toEqual([
      false,
      true,
    ]);
    const [row, ...others] = await liveRows();
    expect(others).toEqual([]);
    const winner = answers.find((a) => a.data.alreadyTaken === false)!;
    for (const answer of answers) {
      expect(answer.data.takenAt).toBe(row.takenAt?.toISOString());
    }
    expect(row.syncVersion).toBe(winner.data.syncVersion);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });
});

describe("what a tap may still change", () => {
  it.each([
    ["skipped", { skipped: true }],
    ["missed", { autoMissed: true }],
  ])("a %s dose becomes taken", async (_name, state) => {
    await prisma().medicationIntakeEvent.update({
      where: { id: rowId },
      data: state,
    });
    expect(await taken(5, "tap-key-1")).toMatchObject({
      status: 200,
      data: { alreadyTaken: false, takenAt: at(5).toISOString() },
    });
    expect(await liveRows()).toMatchObject([
      { skipped: false, autoMissed: false, takenVia: "WEB" },
    ]);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });

  it("an automatic dose becomes the person's own, with its stock taken once", async () => {
    await taken(0);
    await prisma().medicationIntakeEvent.update({
      where: { id: rowId },
      data: { autoRecorded: true, takenVia: "AUTO", idempotencyKey: null },
    });
    expect(await taken(12, "tap-key-1")).toMatchObject({
      status: 200,
      data: { alreadyTaken: false, takenAt: at(12).toISOString() },
    });
    expect(await liveRows()).toMatchObject([
      { autoRecorded: false, takenVia: "WEB", takenAt: at(12) },
    ]);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });

  it("the undo of a skip puts the take back", async () => {
    await taken(5, "tap-key-1");
    expect(await mark({ status: "skipped" }, "skip-key-1")).toMatchObject({
      status: 200,
      data: { alreadyTaken: false, skipped: true },
    });
    expect(await unitsLeft()).toBe(STOCK);

    expect(await taken(9, "undo-key-1")).toMatchObject({
      status: 200,
      data: { alreadyTaken: false, takenAt: at(9).toISOString() },
    });
    expect(await liveRows()).toMatchObject([
      { takenAt: at(9), skipped: false, idempotencyKey: "undo-key-1" },
    ]);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });

  it("the undo of a take puts an earlier skip back", async () => {
    await mark({ status: "skipped" }, "skip-key-1");
    await taken(5, "tap-key-1");
    expect(await mark({ status: "skipped" }, "undo-key-1")).toMatchObject({
      status: 200,
      data: { skipped: true },
    });
    expect(await liveRows()).toMatchObject([{ takenAt: null, skipped: true }]);
    expect(await unitsLeft()).toBe(STOCK);
  });

  it("the undo of the person's own take opens the dose again", async () => {
    await taken(5, "tap-key-1");
    expect(await undo({ expectedIdempotencyKey: "tap-key-1" })).toBeLessThan(
      300,
    );
    expect(await liveRows()).toEqual([]);
    expect(await unitsLeft()).toBe(STOCK);
  });

  it("the injection site is added to a take afterwards, and nothing else", async () => {
    await taken(5, "tap-key-1");
    expect(
      await mark({ status: "taken", injectionSite: "ABDOMEN_LEFT" }),
    ).toMatchObject({ status: 200, data: { alreadyTaken: false } });
    expect(await liveRows()).toMatchObject([
      {
        takenAt: at(5),
        injectionSite: "ABDOMEN_LEFT",
        idempotencyKey: "tap-key-1",
      },
    ]);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });

  it("a pinned dose moves to its slot", async () => {
    await prisma().medicationIntakeEvent.update({
      where: { id: rowId },
      data: { scheduledFor: at(300), takenAt: at(300) },
    });
    expect(
      await mark(
        {
          status: "taken",
          takenAt: at(300).toISOString(),
          forceSlotInstant: SLOT.toISOString(),
        },
        "pin-key-1",
      ),
    ).toMatchObject({
      status: 200,
      data: { alreadyTaken: false, slotInstant: SLOT.toISOString() },
    });
    expect(await liveRows()).toMatchObject([
      { scheduledFor: SLOT, takenAt: at(300), attributionSource: "USER_PIN" },
    ]);
  });
});

describe("a take without a key over a keyed skip", () => {
  // The app's undo of its own skip names the skip's key; the take somebody
  // recorded over it is not that skip any more.
  it("is not removed by the undo of the skip", async () => {
    const { POST } = await import("@/app/api/medications/[id]/intake/route");
    await POST(
      request(`/api/medications/${medicationId}/intake`, "POST", {
        scheduledFor: SLOT.toISOString(),
        skipped: true,
        idempotencyKey: "skip-key-1",
      }),
      { params: Promise.resolve({ id: medicationId }) },
    );
    await takenElsewhere(5);
    expect(await undo({ expectedIdempotencyKey: "skip-key-1" })).toBe(409);
    expect(await liveRows()).toMatchObject([{ takenAt: at(5) }]);
  });
});
