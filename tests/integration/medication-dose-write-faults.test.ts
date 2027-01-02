/**
 * What a dose write leaves behind when the database gets in its way, through
 * the shipped routes and real Postgres.
 *
 *   - A dose and the stock it draws are one write: a deadlock undoes both and
 *     both are written on the second try, never the dose without its stock.
 *   - A batch entry that ran out of time on a lock fails the request, with no
 *     word of the database's error, and nothing is stored as its answer: the
 *     phone sends it again and the dose lands.
 *   - A Telegram message delivered twice does not write back an outcome the
 *     person has corrected since.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { lockSlot, slotLockKey } from "@/lib/medications/scheduling/slot-lock";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("next/headers", async () =>
  (await import("./medication-dose-state-fixtures")).nextHeadersMock(),
);

const USER = "user-dose-faults";
const STOCK = 30;
const DAY_MS = 86_400_000;
/** Yesterday, 08:00 UTC: the slot of the 08:00 schedule. */
const SLOT = new Date(
  Math.floor(Date.now() / DAY_MS) * DAY_MS - DAY_MS + 8 * 3_600_000,
);
const TAKEN_AT = new Date(SLOT.getTime() + 5 * 60_000).toISOString();
const prisma = () => getPrismaClient();
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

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
  const createdAt = new Date(SLOT.getTime() - 30 * DAY_MS);
  const medication = await prisma().medication.create({
    data: {
      userId: USER,
      name: "Ramipril",
      dose: "5 mg",
      externalSource: "APPLE_HEALTH",
      externalId: "hk-concept",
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
  const row = await prisma().medicationIntakeEvent.create({
    data: {
      userId: USER,
      medicationId,
      scheduledFor: SLOT,
      source: "REMINDER",
    },
  });
  rowId = row.id;
});

function request(url: string, method: string, body: unknown, key?: string) {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(key && { "idempotency-key": key }),
    },
    body: JSON.stringify(body),
  });
}

async function onTheCard() {
  const { POST } = await import("@/app/api/medications/intake/route");
  return POST(
    request("/api/medications/intake", "POST", {
      intakeId: rowId,
      status: "taken",
      takenAt: TAKEN_AT,
    }),
  );
}

async function onItsSlot() {
  const { POST } = await import("@/app/api/medications/[id]/intake/route");
  return POST(
    request(`/api/medications/${medicationId}/intake`, "POST", {
      scheduledFor: SLOT.toISOString(),
      takenAt: TAKEN_AT,
    }),
    { params: Promise.resolve({ id: medicationId }) },
  );
}

async function inABatch(entry: Record<string, unknown> = {}, key?: string) {
  const { POST } = await import("@/app/api/medications/intake/bulk/route");
  return POST(
    request(
      "/api/medications/intake/bulk",
      "POST",
      {
        entries: [
          {
            medicationId,
            scheduledFor: SLOT.toISOString(),
            takenAt: TAKEN_AT,
            ...entry,
          },
        ],
      },
      key,
    ),
  );
}

async function deletedInHealth() {
  const { DELETE } =
    await import("@/app/api/medications/intake/by-external-ids/route");
  return DELETE(
    request("/api/medications/intake/by-external-ids", "DELETE", {
      externalIds: ["hk-1"],
    }),
  );
}

const liveTakes = () =>
  prisma().medicationIntakeEvent.findMany({
    where: { medicationId, deletedAt: null, takenAt: { not: null } },
  });

async function unitsLeft(): Promise<number> {
  const item = await prisma().medicationInventoryItem.findFirstOrThrow({
    where: { medicationId },
  });
  return Number(item.unitsRemaining);
}

/**
 * Hold the stock, let the write take the slot and wait for the stock, then
 * ask for the slot: Postgres ends the write, which waited first.
 */
async function intoADeadlock(write: () => Promise<Response>) {
  let answer: Promise<Response> | undefined;
  await prisma().$transaction(
    async (tx) => {
      await tx.$queryRaw`
        SELECT 1 AS held FROM (
          SELECT pg_advisory_xact_lock(hashtextextended(${medicationId}, 0))
        ) AS lock`;
      answer = write();
      await pause(600);
      await lockSlot(
        tx,
        slotLockKey({ userId: USER, medicationId, slot: SLOT }),
      );
    },
    { timeout: 20_000 },
  );
  return answer!;
}

describe("a dose write that runs into a deadlock", () => {
  it.each([
    ["on the card", onTheCard],
    ["on its slot", onItsSlot],
    ["in a batch", inABatch],
  ])("records the dose with its stock, %s", async (_where, write) => {
    await deletedInHealth(); // loads the routes before the clock matters
    await import("@/app/api/medications/intake/route");
    await import("@/app/api/medications/[id]/intake/route");
    await import("@/app/api/medications/intake/bulk/route");
    const answer = await intoADeadlock(write);
    expect(answer.status).toBeLessThan(300);
    expect(await liveTakes()).toHaveLength(1);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });

  it("removes the dose Health deleted and gives its stock back", async () => {
    await inABatch({ source: "APPLE_HEALTH", externalId: "hk-1" });
    expect(await unitsLeft()).toBe(STOCK - 1);
    const answer = await intoADeadlock(deletedInHealth);
    expect((await answer.json()).data.deletedCount).toBe(1);
    expect(await liveTakes()).toHaveLength(0);
    expect(await unitsLeft()).toBe(STOCK);
  });
});

describe("a dose and its stock", () => {
  // The pack refuses the draw: the dose is not on record without it either.
  it.each([
    ["on the card", onTheCard],
    ["on its slot", onItsSlot],
    ["in a batch", inABatch],
  ])("are recorded together or not at all, %s", async (_where, write) => {
    await prisma().$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION refuse_draw() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'no draw' USING ERRCODE = '55000'; END
      $$ LANGUAGE plpgsql`);
    await prisma().$executeRawUnsafe(`
      CREATE TRIGGER refuse_draw BEFORE UPDATE ON medication_inventory_items
      FOR EACH ROW EXECUTE FUNCTION refuse_draw()`);
    try {
      const answer = await write();
      expect(answer.status).toBe(500);
      expect(await answer.text()).not.toMatch(/no draw|prisma/i);
      expect(await liveTakes()).toHaveLength(0);
    } finally {
      await prisma().$executeRawUnsafe(
        `DROP TRIGGER refuse_draw ON medication_inventory_items`,
      );
      await prisma().$executeRawUnsafe(`DROP FUNCTION refuse_draw()`);
    }
    expect((await write()).status).toBeLessThan(300);
    expect(await liveTakes()).toHaveLength(1);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });
});

/** Hold the slot until the writes stand behind it in this order. */
async function behindEachOther(writes: Array<() => Promise<Response>>) {
  const answers: Array<Promise<Response>> = [];
  await prisma().$transaction(
    async (tx) => {
      await lockSlot(
        tx,
        slotLockKey({ userId: USER, medicationId, slot: SLOT }),
      );
      for (const write of writes) {
        answers.push(write());
        await pause(900);
      }
    },
    { timeout: 20_000 },
  );
  return Promise.all(answers);
}

async function deleted(eventIds: string[]) {
  const { POST } =
    await import("@/app/api/medications/[id]/intake/bulk-delete/route");
  return POST(
    request(`/api/medications/${medicationId}/intake/bulk-delete`, "POST", {
      eventIds,
    }),
    { params: Promise.resolve({ id: medicationId }) },
  );
}

async function edited(body: Record<string, unknown>) {
  const { PUT } =
    await import("@/app/api/medications/[id]/intake/[eventId]/route");
  return PUT(
    request(`/api/medications/${medicationId}/intake/${rowId}`, "PUT", body),
    { params: Promise.resolve({ id: medicationId, eventId: rowId }) },
  );
}

describe("a write that read the dose before a take of it landed", () => {
  it("gives the stock back when the dose is deleted from the history", async () => {
    await deleted(["none"]);
    await import("@/app/api/medications/intake/route");
    const answers = await behindEachOther([onTheCard, () => deleted([rowId])]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    expect(await liveTakes()).toHaveLength(0);
    expect(await unitsLeft()).toBe(STOCK);
  });

  it("draws once when the dose is moved to another slot", async () => {
    // Taken before doses drew stock, then opened and taken again.
    await prisma().medicationIntakeEvent.update({
      where: { id: rowId },
      data: { takenAt: new Date(TAKEN_AT), takenVia: "WEB" },
    });
    await deleted(["none"]);
    await import("@/app/api/medications/intake/route");
    await import("@/app/api/medications/[id]/intake/[eventId]/route");
    const dayBefore = new Date(SLOT.getTime() - DAY_MS).toISOString();
    const answers = await behindEachOther([
      () => edited({ takenAt: null, skipped: false }),
      onTheCard,
      () => edited({ takenAt: TAKEN_AT, forceSlotInstant: dayBefore }),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
    expect(await liveTakes()).toMatchObject([
      { scheduledFor: new Date(dayBefore) },
    ]);
    expect(await unitsLeft()).toBe(STOCK - 1);
  });
});

describe("a batch while a slot is held for long", () => {
  it("fails without the database's words, and lands when sent again", async () => {
    let first: Promise<Response> | undefined;
    await prisma().$transaction(
      async (tx) => {
        await lockSlot(
          tx,
          slotLockKey({ userId: USER, medicationId, slot: SLOT }),
        );
        first = inABatch({}, "batch-key-1");
        await pause(8_000);
      },
      { timeout: 20_000 },
    );
    const answer = await first!;
    expect(answer.status).toBe(500);
    expect(await answer.text()).not.toMatch(/prisma|transaction|\/src\//i);

    const again = await inABatch({}, "batch-key-1");
    expect(again.status).toBe(200);
    expect((await again.json()).data.entries).toMatchObject([
      { status: "updated" },
    ]);
    expect(await liveTakes()).toHaveLength(1);
    expect(await unitsLeft()).toBe(STOCK - 1);
  }, 60_000);
});

describe("a Telegram message delivered twice", () => {
  const correct = async (body: Record<string, unknown>) => {
    const row = await prisma().medicationIntakeEvent.findFirstOrThrow({
      where: { medicationId, deletedAt: null, idempotencyKey: { not: null } },
    });
    const { PUT } =
      await import("@/app/api/medications/[id]/intake/[eventId]/route");
    const res = await PUT(
      request(`/api/medications/${medicationId}/intake/${row.id}`, "PUT", body),
      { params: Promise.resolve({ id: medicationId, eventId: row.id }) },
    );
    expect(res.status).toBe(200);
  };

  it("does not take a dose again that was corrected to skipped", async () => {
    const { markMedicationTaken } = await import("@/lib/telegram-dose-writes");
    const tap = () =>
      markMedicationTaken(USER, medicationId, "telegram:cb:1:2", "en", "UTC");
    await tap();
    await correct({ takenAt: null, skipped: true });
    expect(await tap()).toMatchObject({ ok: true });
    expect(await liveTakes()).toHaveLength(0);
    expect(await unitsLeft()).toBe(STOCK);
  });

  it("does not skip a dose again that was taken after all", async () => {
    const { markMedicationSkipped } =
      await import("@/lib/telegram-dose-writes");
    const tap = () =>
      markMedicationSkipped({
        userId: USER,
        userTz: "UTC",
        medicationId,
        tap: {
          chatId: "1",
          messageId: 3,
          dose: {
            date: new Date().toISOString().slice(0, 10),
            timeOfDay: "08:00",
          },
        },
      });
    expect(await tap()).toMatchObject({ before: null });
    await correct({ takenAt: new Date().toISOString(), skipped: false });
    const before = await prisma().medicationIntakeEvent.findMany({
      where: { medicationId },
      orderBy: { id: "asc" },
    });
    // The correction keeps the take in a row of its own.
    const takes = await liveTakes();
    expect(takes).toHaveLength(1);
    expect(await tap()).toMatchObject({
      before: { id: takes[0].id, takenAt: takes[0].takenAt },
    });
    expect(
      await prisma().medicationIntakeEvent.findMany({
        where: { medicationId },
        orderBy: { id: "asc" },
      }),
    ).toEqual(before);
  });
});
