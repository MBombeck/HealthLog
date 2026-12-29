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

import { behindSlotLock } from "./behind-slot-lock";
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
  code?: string;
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
  const { data, meta } = await res.json();
  return {
    status: res.status,
    ...(meta?.errorCode && { code: meta.errorCode }),
    data,
  };
}

const skippedAt = (tapped: Date, key?: string) =>
  mark({ status: "skipped", takenAt: tapped.toISOString() }, key);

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
    const { syncVersion } = (await taken(5, "tap-key-1")).data;
    expect(
      await mark(
        { status: "skipped", expectedSyncVersion: syncVersion },
        "skip-key-1",
      ),
    ).toMatchObject({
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
    expect(await skippedAt(new Date(), "undo-key-1")).toMatchObject({
      status: 200,
      data: { skipped: true },
    });
    expect(await liveRows()).toMatchObject([{ takenAt: null, skipped: true }]);
    expect(await unitsLeft()).toBe(STOCK);
  });

  // Skipped on the web, skipped once more on a phone without a network, then
  // taken after all: the phone's skip is older than the take it arrives after.
  it("an older skip that arrives late is no undo of the take", async () => {
    await mark({ status: "skipped" }, "web-skip-1");
    const beforeTheTake = new Date();
    await takenElsewhere(60);
    const [recorded] = await liveRows();
    for (const late of [
      () => skippedAt(beforeTheTake, "phone-skip-1"),
      // No time, or one the phone's clock cannot have seen: in doubt it stays.
      () => mark({ status: "skipped" }, "phone-skip-2"),
      () => skippedAt(new Date(Date.now() + 10 * MIN), "phone-skip-3"),
    ]) {
      expect(await late()).toMatchObject({
        status: 200,
        data: { alreadyTaken: true, takenAt: at(60).toISOString() },
      });
    }
    expect(await liveRows()).toEqual([recorded]);
    expect(await unitsLeft()).toBe(STOCK - 1);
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

  it("a late injection site neither moves a corrected time nor takes a skipped dose", async () => {
    await taken(5, "tap-key-1");
    const site = () => mark({ status: "taken", injectionSite: "ABDOMEN_LEFT" });
    await queued<unknown>(() => correctTime(25), site);
    expect(await liveRows()).toMatchObject([
      { takenAt: at(25), injectionSite: "ABDOMEN_LEFT" },
    ]);
    const { PUT } =
      await import("@/app/api/medications/[id]/intake/[eventId]/route");
    const [, late] = await queued<unknown>(
      () =>
        PUT(
          request(`/api/medications/${medicationId}/intake/${rowId}`, "PUT", {
            takenAt: null,
            skipped: true,
          }),
          { params: Promise.resolve({ id: medicationId, eventId: rowId }) },
        ),
      site,
    );
    expect(late).toMatchObject({ status: 409 });
    expect(await liveRows()).toMatchObject([{ takenAt: null, skipped: true }]);
    expect(await unitsLeft()).toBe(STOCK);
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

/** Requests of one dose that queue behind each other on its slot. */
const queued = <T>(...requests: Array<() => Promise<T>>) =>
  behindSlotLock({ userId: USER, medicationId, slot: SLOT }, requests);

const skipped = (key?: string, body: Record<string, unknown> = {}) =>
  mark({ status: "skipped", takenAt: at(10).toISOString(), ...body }, key);

async function bulk(entry: Record<string, unknown>) {
  const { POST } = await import("@/app/api/medications/intake/bulk/route");
  const res = await POST(
    request("/api/medications/intake/bulk", "POST", {
      entries: [{ medicationId, scheduledFor: SLOT.toISOString(), ...entry }],
    }),
  );
  return (await res.json()).data.entries[0] as {
    status: string;
    reason?: string;
    id?: string;
  };
}

describe("a skip never removes a take its sender did not know", () => {
  it("answers alreadyTaken for a card that still shows the dose open", async () => {
    await takenElsewhere(5);
    const [recorded] = await liveRows();
    expect(await skipped("skip-key-1")).toMatchObject({
      status: 200,
      data: { alreadyTaken: true, takenAt: at(5).toISOString() },
    });
    expect(await liveRows()).toEqual([recorded]);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });

  it("nor when it waited behind the take", async () => {
    const [take, skip] = await queued(
      () => taken(5, "tap-key-1"),
      () => skipped("skip-key-1"),
    );
    expect(take.data.alreadyTaken).toBe(false);
    expect(skip.data.alreadyTaken).toBe(true);
    expect(await liveRows()).toMatchObject([{ takenAt: at(5) }]);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });

  it("nor when it is sent again days later", async () => {
    await skipped("skip-key-1");
    await takenElsewhere(5);
    await forgetStoredAnswers();
    expect(await skipped("skip-key-1")).toMatchObject({
      status: 200,
      data: { alreadyTaken: false, takenAt: at(5).toISOString() },
    });
    expect(await liveRows()).toMatchObject([{ takenAt: at(5) }]);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });

  it("but does with the version of the take it saw", async () => {
    await takenElsewhere(5);
    const [{ syncVersion }] = await liveRows();
    expect(
      await skipped("skip-key-1", { expectedSyncVersion: syncVersion + 1 }),
    ).toMatchObject({ status: 409 });
    expect(await unitsLeft()).toBe(STOCK - 1);
    expect(
      await skipped("skip-key-2", { expectedSyncVersion: syncVersion }),
    ).toMatchObject({ status: 200, data: { skipped: true } });
    expect(await unitsLeft()).toBe(STOCK);
  });

  it("and still replaces a take the server recorded on its own", async () => {
    await prisma().medicationIntakeEvent.update({
      where: { id: rowId },
      data: { takenAt: at(0), autoRecorded: true, takenVia: "AUTO" },
    });
    expect(await skipped("skip-key-1")).toMatchObject({
      status: 200,
      data: { skipped: true, alreadyTaken: false },
    });
  });
});

describe("a key whose outcome was replaced since", () => {
  it("does not take a dose again that was corrected to skipped", async () => {
    await taken(5, "tap-key-1");
    const [{ syncVersion }] = await liveRows();
    await skipped("skip-key-1", { expectedSyncVersion: syncVersion });
    await forgetStoredAnswers();
    expect(await taken(5, "tap-key-1")).toMatchObject({
      status: 200,
      data: { alreadyTaken: false, skipped: true },
    });
    expect(
      await bulk({
        takenAt: at(5).toISOString(),
        idempotencyKey: "tap-key-1",
      }),
    ).toMatchObject({ status: "duplicate", id: rowId });
    expect(await liveRows()).toMatchObject([{ skipped: true, takenAt: null }]);
    expect(await unitsLeft()).toBe(STOCK);
  });

  it("nor through the batch, for a dose that came through it", async () => {
    const entry = {
      takenAt: at(5).toISOString(),
      idempotencyKey: "widget-key-1",
    };
    await bulk(entry);
    const [{ syncVersion }] = await liveRows();
    await skipped("skip-key-1", { expectedSyncVersion: syncVersion });
    expect(await bulk(entry)).toMatchObject({ status: "duplicate" });
    expect(await liveRows()).toMatchObject([{ skipped: true, takenAt: null }]);
    expect(await unitsLeft()).toBe(STOCK);
  });

  it("finds the dose after an edit moved it to another slot", async () => {
    await taken(5, "tap-key-1");
    const { PUT } =
      await import("@/app/api/medications/[id]/intake/[eventId]/route");
    const res = await PUT(
      request(`/api/medications/${medicationId}/intake/${rowId}`, "PUT", {
        scheduledFor: at(300).toISOString(),
      }),
      { params: Promise.resolve({ id: medicationId, eventId: rowId }) },
    );
    const moved = (await res.json()).data.id as string;
    await forgetStoredAnswers();
    expect(await taken(5, "tap-key-1")).toMatchObject({
      status: 200,
      data: { id: moved, alreadyTaken: false },
    });
    expect(await liveRows()).toHaveLength(1);
  });

  it("is refused for another medication, on every way", async () => {
    await taken(5, "tap-key-1");
    const other = await prisma().medication.create({
      data: { userId: USER, name: "Ramipril", dose: "5 mg" },
    });
    const open = await prisma().medicationIntakeEvent.create({
      data: {
        userId: USER,
        medicationId: other.id,
        scheduledFor: SLOT,
        source: "REMINDER",
      },
    });
    const REUSED = "medications.intake.idempotencyKey.reused";
    const byRow = await mark(
      { intakeId: open.id, status: "taken", takenAt: at(9).toISOString() },
      "tap-key-1",
    );
    expect([byRow.status, byRow.code]).toEqual([422, REUSED]);

    const { POST } = await import("@/app/api/medications/[id]/intake/route");
    const direct = await POST(
      request(`/api/medications/${other.id}/intake`, "POST", {
        takenAt: at(9).toISOString(),
        idempotencyKey: "tap-key-1",
      }),
      { params: Promise.resolve({ id: other.id }) },
    );
    expect(direct.status).toBe(422);
    expect((await direct.json()).meta.errorCode).toBe(REUSED);

    expect(
      await bulk({
        medicationId: other.id,
        takenAt: at(9).toISOString(),
        idempotencyKey: "tap-key-1",
      }),
    ).toMatchObject({ status: "skipped", reason: "idempotency_key_reused" });
    expect(
      await prisma().medicationIntakeEvent.count({
        where: { medicationId: other.id, takenAt: { not: null } },
      }),
    ).toBe(0);
  });

  it("with two bodies in flight is the person's own tap both times", async () => {
    const answers = await queued(
      () => taken(5, "tap-key-1"),
      () => taken(6, "tap-key-1"),
    );
    expect(answers.map((a) => [a.status, a.data.alreadyTaken])).toEqual([
      [200, false],
      [200, false],
    ]);
    expect(await liveRows()).toMatchObject([{ takenAt: at(5) }]);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });
});

describe("a pin onto a slot", () => {
  it("at the very minute of the slot is the dose, not an extra one", async () => {
    await prisma().medicationIntakeEvent.update({
      where: { id: rowId },
      data: { scheduledFor: at(300) },
    });
    const pin = { status: "taken", forceSlotInstant: SLOT.toISOString() };
    expect(
      await mark({ ...pin, takenAt: SLOT.toISOString() }, "pin-key-1"),
    ).toMatchObject({ status: 200, data: { alreadyTaken: false } });
    const { GET } =
      await import("@/app/api/medications/[id]/dose-history/route");
    const span = new URLSearchParams({
      from: at(-60).toISOString(),
      to: at(400).toISOString(),
    });
    const res = await GET(
      request(`/api/medications/${medicationId}/dose-history?${span}`, "GET"),
      { params: Promise.resolve({ id: medicationId }) },
    );
    const { rows } = (await res.json()).data as {
      rows: { at: string; kind: string; status: string }[];
    };
    expect(rows.map((r) => [r.at, r.kind, r.status])).toEqual([
      [SLOT.toISOString(), "slot", "taken_on_time"],
    ]);
  });

  it("that was skipped replaces the skip", async () => {
    await skippedAt(at(5), "skip-key-1");
    expect(
      await mark(
        {
          status: "taken",
          takenAt: at(40).toISOString(),
          forceSlotInstant: SLOT.toISOString(),
        },
        "pin-key-1",
      ),
    ).toMatchObject({ status: 200, data: { alreadyTaken: false } });
    expect(await liveRows()).toMatchObject([
      { takenAt: at(40), skipped: false },
    ]);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });
});

describe("a pin onto a slot that holds a take", () => {
  it.each([
    ["another time", { takenAt: at(40).toISOString() }],
    ["no time", {}],
  ])("is refused on the dose's own slot as well, with %s", async (_, time) => {
    await takenElsewhere(5);
    const before = await liveRows();
    const answer = await mark(
      { status: "taken", ...time, forceSlotInstant: SLOT.toISOString() },
      "pin-key-1",
    );
    expect([answer.status, answer.code]).toEqual([
      422,
      "medications.intake.force_slot.occupied",
    ]);
    expect(await liveRows()).toEqual(before);
  });

  it("writes nothing for the time the take already has", async () => {
    await takenElsewhere(5);
    const before = await liveRows();
    const pin = { status: "taken", forceSlotInstant: SLOT.toISOString() };
    expect(
      await mark({ ...pin, takenAt: at(5).toISOString() }, "pin-key-1"),
    ).toMatchObject({ status: 200, data: { alreadyTaken: true } });
    expect(await liveRows()).toEqual(before);
  });
});

describe("somebody who looks after the record", () => {
  it("cannot skip a dose the owner took while the skip waited", async () => {
    const { updateIntakeStatus } =
      await import("@/lib/medications/update-intake-status/update-intake-status");
    const { findIntakeForStatusUpdate } =
      await import("@/lib/medications/update-intake-status/admission");
    const existing = await findIntakeForStatusUpdate({
      userId: USER,
      intakeId: rowId,
    });
    const [, skip] = await queued<unknown>(
      () => taken(5, "tap-key-1"),
      () =>
        updateIntakeStatus(
          {
            user: { id: USER, timezone: "UTC" },
            actorId: "guardian",
            existing: existing!,
            ipAddress: null,
            originDeviceToken: null,
            takenVia: "WEB",
            idempotencyKey: null,
          },
          { intakeId: rowId, status: "skipped" },
        ),
    );
    expect(skip).toMatchObject({
      kind: "refused",
      status: 403,
      errorCode: "sharing.not_permitted",
    });
    expect(await liveRows()).toMatchObject([{ takenAt: at(5) }]);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });
});
