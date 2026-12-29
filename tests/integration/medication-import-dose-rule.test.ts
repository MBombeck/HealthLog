/**
 * A dose history file follows the same rule for one dose as every other
 * writer (`scheduling/dose-rule.ts`), against real Postgres.
 *
 * The import inserts its rows and lets the live slot unique drop the ones the
 * ledger already holds. A slot nobody answered has a row as well, the
 * projected or missed one, so a take the file records for it used to be
 * dropped as "already recorded" and the dose stayed missed.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _setMedicationIntakeImportPrismaForTests,
  processMedicationIntakeImportJob,
  type MedicationImportProgress,
} from "@/lib/jobs/medication-intake-import";
import { toJson } from "@/lib/db";
import { lockSlot, slotLockKey } from "@/lib/medications/scheduling/slot-lock";

import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: vi.fn(),
}));

const USER = "user-import-rule";
const DAY_MS = 86_400_000;
const at = (day: number, hour = 8, minute = 0) =>
  new Date(
    Math.floor(Date.now() / DAY_MS) * DAY_MS -
      day * DAY_MS +
      hour * 3_600_000 +
      minute * 60_000,
  );
const prisma = () => getPrismaClient();
let medicationId = "";

beforeEach(async () => {
  await truncateAllTables(prisma());
  _setMedicationIntakeImportPrismaForTests(prisma());
  await prisma().user.create({
    data: {
      id: USER,
      username: USER,
      email: `${USER}@example.test`,
      timezone: "UTC",
    },
  });
  const med = await prisma().medication.create({
    data: {
      userId: USER,
      name: "Ramipril",
      dose: "5 mg",
      createdAt: at(30),
      inventoryItems: {
        create: [
          {
            userId: USER,
            unitsTotal: 30,
            unitsRemaining: 30,
            createdAt: at(30),
          },
        ],
      },
    },
  });
  medicationId = med.id;
});

afterAll(() => _setMedicationIntakeImportPrismaForTests(null));

function row(day: number, data: Record<string, unknown>) {
  return prisma().medicationIntakeEvent.create({
    data: {
      userId: USER,
      medicationId,
      scheduledFor: at(day),
      source: "REMINDER",
      ...data,
    },
  });
}

async function importFile(
  entries: Array<{ day: number; takenAt: Date | null }>,
) {
  const progress: MedicationImportProgress = {
    processed: 0,
    total: entries.length,
    imported: 0,
    skippedByReason: {},
    touchedDays: [],
    rollupProcessed: 0,
  };
  const job = await prisma().medicationIntakeImportJob.create({
    data: {
      recordUserId: USER,
      actorUserId: USER,
      medicationId,
      payload: toJson({
        entries: entries.map((entry) => ({
          scheduledFor: at(entry.day).toISOString(),
          takenAt: entry.takenAt?.toISOString() ?? null,
          idempotencyKey: `import-${medicationId}-${entry.day}`,
        })),
      }),
      progress: toJson(progress),
    },
  });
  return processMedicationIntakeImportJob(job.id);
}

async function liveRow(day: number) {
  return prisma().medicationIntakeEvent.findFirstOrThrow({
    where: { medicationId, scheduledFor: at(day), deletedAt: null },
  });
}

async function unitsLeft(): Promise<number> {
  const item = await prisma().medicationInventoryItem.findFirstOrThrow({
    where: { medicationId },
  });
  return Number(item.unitsRemaining);
}

describe("a history file and the doses already there", () => {
  it("answers open, missed, skipped and automatic doses, and leaves a recorded take", async () => {
    await row(9, {}); // open
    await row(8, { autoMissed: true });
    await row(7, { skipped: true });
    await row(6, {
      takenAt: at(6),
      autoRecorded: true,
      takenVia: "AUTO",
      inventoryConsumption: [],
    });
    await row(5, { takenAt: at(5, 8, 5), takenVia: "WEB" });
    await row(4, { takenAt: at(4, 8, 5), takenVia: "WEB" });

    const result = await importFile([
      { day: 9, takenAt: at(9, 8, 10) },
      { day: 8, takenAt: at(8, 8, 10) },
      { day: 7, takenAt: at(7, 8, 10) },
      { day: 6, takenAt: at(6, 8, 10) },
      { day: 5, takenAt: at(5, 8, 10) },
      { day: 4, takenAt: null },
      { day: 3, takenAt: at(3, 8, 10) },
    ]);
    expect(result).toMatchObject({ imported: 5, skipped: 2 });

    for (const day of [9, 8, 7, 6, 3]) {
      expect(await liveRow(day)).toMatchObject({
        takenAt: at(day, 8, 10),
        skipped: false,
        autoMissed: false,
        autoRecorded: false,
      });
    }
    for (const day of [5, 4]) {
      expect(await liveRow(day)).toMatchObject({
        takenAt: at(day, 8, 5),
        skipped: false,
        takenVia: "WEB",
      });
    }
    // Four doses new to the stock; the automatic one had taken its own.
    expect(await unitsLeft()).toBe(26);

    // The same file again changes nothing.
    expect(
      await importFile([
        { day: 9, takenAt: at(9, 8, 10) },
        { day: 7, takenAt: at(7, 8, 10) },
      ]),
    ).toMatchObject({ imported: 0, skipped: 2 });
    expect(await unitsLeft()).toBe(26);
  });

  it("does not claim a dose only Apple Health recorded", async () => {
    await row(9, {
      takenAt: at(9, 8, 5),
      takenVia: "APPLE_HEALTH",
      externalId: "hk-9",
    });
    expect(await importFile([{ day: 9, takenAt: at(9, 8, 10) }])).toMatchObject(
      { imported: 0, skipped: 1 },
    );
    expect(await liveRow(9)).toMatchObject({
      takenAt: at(9, 8, 5),
      takenVia: "APPLE_HEALTH",
    });
  });

  // A take holds its slot and then waits for the stock. The import gives the
  // stock of an automatic take back on the way, and must not hold it while it
  // waits for another slot.
  it("does not hold the stock while it waits for a slot", async () => {
    await row(6, {
      takenAt: at(6),
      autoRecorded: true,
      takenVia: "AUTO",
      inventoryConsumption: [],
    });
    await row(5, {});
    let running: Promise<unknown> = Promise.resolve();
    const stockIsFree = await prisma().$transaction(
      async (tx) => {
        const ref = { userId: USER, medicationId, slot: at(5) };
        await lockSlot(tx, slotLockKey(ref));
        running = importFile([
          { day: 6, takenAt: null },
          { day: 5, takenAt: at(5, 8, 10) },
        ]);
        await new Promise((done) => setTimeout(done, 2_500));
        const [{ free }] = await tx.$queryRaw<[{ free: boolean }]>`
          SELECT pg_try_advisory_xact_lock(hashtextextended(${medicationId}, 0)) AS free`;
        return free;
      },
      { timeout: 20_000 },
    );
    expect(await running).toMatchObject({ imported: 2 });
    expect(stockIsFree).toBe(true);
  });

  it("lands on a missed dose that still carries an old stock stamp", async () => {
    await row(9, { autoMissed: true, inventoryConsumption: [] });
    expect(await importFile([{ day: 9, takenAt: at(9, 8, 10) }])).toMatchObject(
      { imported: 1, skipped: 0 },
    );
    expect((await liveRow(9)).takenAt).toEqual(at(9, 8, 10));
  });

  it("leaves a dose skipped since it was imported skipped", async () => {
    await importFile([{ day: 9, takenAt: at(9, 8, 10) }]);
    const imported = await liveRow(9);
    const { updateIntakeStatus } =
      await import("@/lib/medications/update-intake-status/update-intake-status");
    const { findIntakeForStatusUpdate } =
      await import("@/lib/medications/update-intake-status/admission");
    await updateIntakeStatus(
      {
        user: { id: USER, timezone: "UTC" },
        actorId: USER,
        existing: (await findIntakeForStatusUpdate({
          userId: USER,
          intakeId: imported.id,
        }))!,
        ipAddress: null,
        originDeviceToken: null,
        takenVia: "WEB",
        idempotencyKey: "skip-key-1",
      },
      {
        intakeId: imported.id,
        status: "skipped",
        expectedSyncVersion: imported.syncVersion,
      },
    );
    expect(await liveRow(9)).toMatchObject({ skipped: true });

    expect(await importFile([{ day: 9, takenAt: at(9, 8, 10) }])).toMatchObject(
      { imported: 0, skipped: 1 },
    );
    expect(await liveRow(9)).toMatchObject({ skipped: true, takenAt: null });
    expect(await unitsLeft()).toBe(30);
  });

  it("leaves a dose the person deleted deleted when no person sent the file", async () => {
    await importFile([{ day: 9, takenAt: at(9, 8, 10) }]);
    await prisma().medicationIntakeEvent.updateMany({
      where: { medicationId },
      data: { deletedAt: new Date() },
    });
    await row(9, {});

    expect(await importFile([{ day: 9, takenAt: at(9, 8, 10) }])).toMatchObject(
      { imported: 0, skipped: 1 },
    );
    expect((await liveRow(9)).takenAt).toBeNull();
  });

  it("takes nothing off a pack registered after the dose", async () => {
    await prisma().medicationInventoryItem.updateMany({
      data: { createdAt: new Date(), containerType: "PEN" },
    });
    await importFile([
      { day: 20, takenAt: at(20) },
      { day: 40, takenAt: at(40) },
    ]);
    expect(
      await prisma().medicationInventoryItem.findFirstOrThrow(),
    ).toMatchObject({ state: "ACTIVE", firstUseAt: null, expiresAt: null });
    expect(await unitsLeft()).toBe(30);
  });
});
