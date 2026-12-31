/**
 * Correcting a dose on the version it was read at
 * (`PUT /api/medications/{id}/intake/{eventId}` with `expectedSyncVersion`),
 * and putting a dose back the way it was: what the undo of a phone does.
 * Through the shipped routes and real Postgres.
 *
 * A dose somebody changed since answers 409 and stays as it is, stock
 * included, also when the edit moves it to another slot. Without the field the
 * edit is unchecked.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";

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

async function undo(precondition: Record<string, string>, key?: string) {
  const { DELETE } =
    await import("@/app/api/medications/[id]/intake/[eventId]/route");
  const res = await DELETE(
    request(
      `/api/medications/${medicationId}/intake/${rowId}?${new URLSearchParams(precondition)}`,
      "DELETE",
      undefined,
      key,
    ),
    { params: Promise.resolve({ id: medicationId, eventId: rowId }) },
  );
  return res.status;
}

async function edit(body: Record<string, unknown>, id = rowId, key?: string) {
  const { PUT } =
    await import("@/app/api/medications/[id]/intake/[eventId]/route");
  const res = await PUT(
    request(`/api/medications/${medicationId}/intake/${id}`, "PUT", body, key),
    { params: Promise.resolve({ id: medicationId, eventId: id }) },
  );
  const { data, meta } = await res.json();
  return {
    status: res.status,
    code: meta?.errorCode as string | undefined,
    data: data as Answer["data"],
  };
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

const CHANGED = {
  status: 409,
  code: "medications.intake.changedSinceSeen",
  data: null,
};

describe("an edit on the version it was read at", () => {
  it("writes when nobody changed the dose since", async () => {
    const seen = (await taken(5)).data.syncVersion;
    const answer = await edit({
      takenAt: at(20).toISOString(),
      expectedSyncVersion: seen,
    });
    expect(answer).toMatchObject({
      status: 200,
      data: { takenAt: at(20).toISOString(), syncVersion: seen + 1 },
    });
    expect(await unitsLeft()).toBe(STOCK - 1);
  });

  it.each([
    ["on its slot", { takenAt: null, skipped: true }],
    [
      "that would move the dose",
      { takenAt: null, skipped: false, scheduledFor: at(300).toISOString() },
    ],
  ])("is refused %s when the dose changed", async (_name, change) => {
    const seen = (await taken(5)).data.syncVersion;
    await edit({ takenAt: at(20).toISOString() });
    const before = await liveRows();

    expect(await edit({ ...change, expectedSyncVersion: seen })).toEqual(
      CHANGED,
    );
    expect(await liveRows()).toEqual(before);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });

  it("is unchecked without the field", async () => {
    await taken(5);
    await edit({ takenAt: at(20).toISOString() });
    expect(await edit({ takenAt: null, skipped: true })).toMatchObject({
      status: 200,
      data: { skipped: true },
    });
    expect(await unitsLeft()).toBe(STOCK);
  });

  it("refuses a version it cannot read, and writes nothing", async () => {
    await taken(5);
    for (const expectedSyncVersion of [null, "1", -1, 1.5]) {
      const answer = await edit({
        takenAt: at(20).toISOString(),
        expectedSyncVersion,
      });
      expect(answer.status).toBe(422);
    }
    expect(await liveRows()).toMatchObject([{ takenAt: at(5) }]);
  });

  it.each([
    [
      "in place",
      { takenAt: null, skipped: true },
      { takenAt: at(20).toISOString() },
    ],
    [
      "onto another slot",
      { takenAt: null, skipped: false, scheduledFor: at(300).toISOString() },
      { takenAt: null, skipped: false, scheduledFor: at(360).toISOString() },
    ],
  ])("two at once, %s: one is written", async (_name, first, second) => {
    const expectedSyncVersion = (await taken(5)).data.syncVersion;
    const answers = await Promise.all([
      edit({ ...first, expectedSyncVersion }),
      edit({ ...second, expectedSyncVersion }),
    ]);
    // The loser of a move finds the row it named gone.
    expect(answers.filter((a) => a.status === 200)).toHaveLength(1);
    expect(
      answers.filter((a) => a.status === 409 || a.status === 404),
    ).toHaveLength(1);
    const [row, ...others] = await liveRows();
    expect(others).toEqual([]);
    expect(await unitsLeft()).toBe(row.takenAt ? STOCK - 1 : STOCK);
  });

  it.each([
    ["in place", { takenAt: null, skipped: true }],
    [
      "onto another slot",
      { takenAt: null, skipped: false, scheduledFor: at(300).toISOString() },
    ],
  ])("answers its own repeat %s with the first answer", async (_name, body) => {
    const expectedSyncVersion = (await taken(5)).data.syncVersion;
    const first = await edit(
      { ...body, expectedSyncVersion },
      rowId,
      "edit-key-1",
    );
    expect(first.status).toBe(200);
    expect(
      await edit({ ...body, expectedSyncVersion }, rowId, "edit-key-1"),
    ).toEqual(first);
    expect(await unitsLeft()).toBe(STOCK);
  });

  it("answers the repeat of an undo with the first answer", async () => {
    const { syncVersion } = (await taken(5)).data;
    const seen = { expectedSyncVersion: String(syncVersion) };
    expect(await undo(seen, "undo-key-1")).toBe(200);
    expect(await undo(seen, "undo-key-1")).toBe(200);
    expect(await unitsLeft()).toBe(STOCK);
  });

  it("answers 404 for a dose removed since", async () => {
    const seen = (await taken(5)).data.syncVersion;
    await undo({ expectedSyncVersion: String(seen) });
    expect(
      await edit({ takenAt: null, skipped: true, expectedSyncVersion: seen }),
    ).toMatchObject({ status: 404 });
    expect(await liveRows()).toEqual([]);
    expect(await unitsLeft()).toBe(STOCK);
  });
});

describe("putting a dose back the way it was", () => {
  it("open again, with its stock back", async () => {
    const { syncVersion } = (await taken(5, "tap-key-1")).data;
    expect(
      await edit({
        takenAt: null,
        skipped: false,
        expectedSyncVersion: syncVersion,
      }),
    ).toMatchObject({ status: 200, data: { id: rowId, takenAt: null } });
    expect(await liveRows()).toMatchObject([
      {
        scheduledFor: SLOT,
        takenAt: null,
        skipped: false,
        autoMissed: false,
        autoRecorded: false,
        inventoryConsumption: null,
      },
    ]);
    expect(await unitsLeft()).toBe(STOCK);

    // A repeat of the tap that was taken back does not take the dose again.
    await prisma().idempotencyKey.deleteMany();
    expect(await taken(5, "tap-key-1")).toMatchObject({
      status: 200,
      data: { alreadyTaken: false, takenAt: null },
    });
    // A new tap does.
    expect(await taken(30, "tap-key-2")).toMatchObject({
      data: { alreadyTaken: false, takenAt: at(30).toISOString() },
    });
    expect(await unitsLeft()).toBe(STOCK - 1);
  });

  it("skipped again", async () => {
    await mark({ status: "skipped" });
    const { syncVersion } = (await taken(5)).data;
    await edit({
      takenAt: null,
      skipped: true,
      expectedSyncVersion: syncVersion,
    });
    expect(await liveRows()).toMatchObject([{ takenAt: null, skipped: true }]);
    expect(await unitsLeft()).toBe(STOCK);
  });

  it("back on the slot it was moved from, under a new id", async () => {
    // Open three hours early, on no slot of the plan: the take moves to 08:00.
    await prisma().medicationIntakeEvent.update({
      where: { id: rowId },
      data: { scheduledFor: at(-180) },
    });
    const { id, syncVersion } = (await taken(5)).data;
    const answer = await edit(
      {
        takenAt: null,
        skipped: false,
        scheduledFor: at(-180).toISOString(),
        expectedSyncVersion: syncVersion,
      },
      id,
    );
    expect(answer.status).toBe(200);
    expect(answer.data.id).not.toBe(id);
    expect(await liveRows()).toMatchObject([
      { scheduledFor: at(-180), takenAt: null, skipped: false },
    ]);
    expect(await unitsLeft()).toBe(STOCK);
  });

  it("taken again with its own time after a skip, as the person's own take", async () => {
    await prisma().medicationIntakeEvent.update({
      where: { id: rowId },
      data: { takenAt: at(0), autoRecorded: true, takenVia: "AUTO" },
    });
    const { syncVersion } = (await mark({ status: "skipped" })).data;
    await edit({
      takenAt: at(0).toISOString(),
      skipped: false,
      expectedSyncVersion: syncVersion,
    });
    // Who had recorded it is not brought back: this take is the person's.
    expect(await liveRows()).toMatchObject([
      { takenAt: at(0), autoRecorded: false, takenVia: "WEB" },
    ]);
  });
});

describe("the amount of a recorded dose", () => {
  /** A take at 08:05 with "half a pen" written on it. */
  async function takenWithAmount() {
    await taken(5);
    expect(await edit({ doseTaken: "half a pen" })).toMatchObject({
      status: 200,
      data: {
        id: rowId,
        doseTaken: "half a pen",
        takenAt: at(5).toISOString(),
      },
    });
  }
  const move = { scheduledFor: at(300).toISOString() };

  it("is set, corrected and taken off, and the stock stays", async () => {
    await takenWithAmount();
    expect(await unitsLeft()).toBe(STOCK - 1);
    await edit({ doseTaken: " 2 mg " });
    expect(await liveRows()).toMatchObject([{ doseTaken: "2 mg" }]);
    await edit({ doseTaken: null });
    expect(await liveRows()).toMatchObject([
      { doseTaken: null, takenAt: at(5) },
    ]);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });

  it("takes the same stock on a new dose with another amount", async () => {
    const { POST } = await import("@/app/api/medications/[id]/intake/route");
    const res = await POST(
      request(`/api/medications/${medicationId}/intake`, "POST", {
        takenAt: at(5).toISOString(),
        skipped: false,
        doseTaken: "2 mg",
      }),
      { params: Promise.resolve({ id: medicationId }) },
    );
    expect(res.status).toBe(201);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });

  it.each([
    ["in place", {}],
    ["onto another slot", move],
  ])("stays when an older app corrects the time %s", async (_name, more) => {
    await takenWithAmount();
    const answer = await edit({
      takenAt: at(20).toISOString(),
      skipped: false,
      ...more,
    });
    expect(answer.status).toBe(200);
    expect(await liveRows()).toMatchObject([
      { doseTaken: "half a pen", takenAt: at(20) },
    ]);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });

  it.each([["2 mg"], [null]])(
    "is written as %s when the same edit moves the dose",
    async (doseTaken) => {
      await takenWithAmount();
      expect((await edit({ ...move, doseTaken })).status).toBe(200);
      expect(await liveRows()).toMatchObject([
        { doseTaken, scheduledFor: at(300), takenAt: at(5) },
      ]);
      expect(await unitsLeft()).toBe(STOCK - 1);
    },
  );

  it("belongs to a taken dose only", async () => {
    await edit({ takenAt: null, skipped: true, doseTaken: "2 mg" });
    expect(await liveRows()).toMatchObject([
      { skipped: true, doseTaken: null },
    ]);
    // Taken after all, with its amount, in one edit.
    await edit({
      takenAt: at(5).toISOString(),
      skipped: false,
      doseTaken: "2 mg",
    });
    expect(await liveRows()).toMatchObject([{ doseTaken: "2 mg" }]);
    await edit({ takenAt: null, skipped: true });
    expect(await liveRows()).toMatchObject([
      { skipped: true, doseTaken: null },
    ]);
  });

  it("refuses an empty or overlong text, and a version it was not read at", async () => {
    const { syncVersion } = (await taken(5)).data;
    for (const doseTaken of ["", "  ", "x".repeat(51), 2]) {
      expect((await edit({ doseTaken })).status).toBe(422);
    }
    await edit({ takenAt: at(20).toISOString() });
    expect(
      await edit({ doseTaken: "2 mg", expectedSyncVersion: syncVersion }),
    ).toEqual(CHANGED);
    expect(await liveRows()).toMatchObject([{ doseTaken: null }]);
  });

  it.each([
    ["READ", 403],
    ["WRITE", 403],
    ["MANAGE", 200],
  ] as const)("with %s access answers %i", async (access, status) => {
    await takenWithAmount();
    const helper = await prisma().user.create({
      data: { username: "helper", email: "helper@example.test" },
    });
    const { inviteGrant, acceptGrant } = await import("@/lib/sharing/grants");
    const { id: grantId } = await inviteGrant({
      grantorId: USER,
      granteeId: helper.id,
      access,
      scope: null,
    });
    await acceptGrant({ grantId, granteeId: helper.id });
    const session = await prisma().session.create({
      data: { userId: helper.id, expiresAt: new Date(Date.now() + 3_600_000) },
    });
    await switchSessionTo(session.id, USER);
    cookieJar.set("healthlog_session", session.id);

    expect((await edit({ doseTaken: "2 mg" })).status).toBe(status);
    expect(await liveRows()).toMatchObject([
      { userId: USER, doseTaken: status === 200 ? "2 mg" : "half a pen" },
    ]);
    if (status !== 200) return;
    const log = await prisma().auditLog.findFirstOrThrow({
      where: { action: "medication.intake.update", actorUserId: helper.id },
    });
    expect(log.userId).toBe(USER);
    expect(JSON.stringify(log.details)).toContain("half a pen");
  });
});
