/**
 * The amount written with a take belongs to that take. A dose corrected to
 * skipped, or opened again, holds none, and the next take of it is for the
 * plan's amount: on the row and in the supply.
 *
 * Every way out of a take is driven through its route, then the dose is taken
 * again without an amount.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";
import {
  eventDelete,
  eventPut,
  perMedPost,
  readToday,
  setupDoseFixture,
  statusPost,
} from "./medication-dose-state-fixtures";

vi.mock("next/headers", async () =>
  (await import("./medication-dose-state-fixtures")).nextHeadersMock(),
);

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
});

const STOCK = 20;

/** One daily slot of one tablet, and a take of it recorded as two tablets. */
async function takenAsTwo() {
  const prisma = getPrismaClient();
  const { user, medId, slot } = await setupDoseFixture({ offsetHours: 0 });
  await prisma.medication.update({
    where: { id: medId },
    data: { dose: "1 tablets", unitsPerDose: 1 },
  });
  await prisma.medicationInventoryItem.create({
    data: {
      userId: user.id,
      medicationId: medId,
      state: "IN_USE",
      containerType: "BOTTLE",
      unitsTotal: STOCK,
      unitsRemaining: STOCK,
      firstUseAt: new Date(Date.now() - 86_400_000),
    },
  });
  const res = await perMedPost(medId, {
    skipped: false,
    scheduledFor: slot.toISOString(),
    doseTaken: "2 tablets",
  });
  expect(res.status).toBeLessThan(300);
  const { id } = ((await res.json()) as { data: { id: string } }).data;
  expect((await rowOf(id)).doseTaken).toBe("2 tablets");
  return { userId: user.id, medId, slot, id, stock: () => stockOf(medId) };
}

const rowOf = (id: string) =>
  getPrismaClient().medicationIntakeEvent.findUniqueOrThrow({ where: { id } });

async function stockOf(medicationId: string) {
  const item = await getPrismaClient().medicationInventoryItem.findFirstOrThrow(
    { where: { medicationId } },
  );
  return Number(item.unitsRemaining);
}

/** The skip as the undo of a take, or by somebody who saw the row, sends it. */
async function skipById(id: string) {
  const { syncVersion } = await rowOf(id);
  return statusPost({
    intakeId: id,
    status: "skipped",
    expectedSyncVersion: syncVersion,
  });
}

describe("an amount leaves with the take it was written with", () => {
  it("is gone from a dose corrected to skipped, and from its next take", async () => {
    const { id, stock } = await takenAsTwo();
    expect((await skipById(id)).status).toBe(200);
    expect(await rowOf(id)).toMatchObject({ skipped: true, doseTaken: null });
    expect(await stock()).toBe(STOCK);

    const again = await statusPost({ intakeId: id, status: "taken" });
    expect(again.status).toBe(200);
    expect(await rowOf(id)).toMatchObject({ skipped: false, doseTaken: null });
    const listed = (await readToday()).find((row) => row.id === id) as
      { doseTaken?: string | null } | undefined;
    if (listed) expect(listed.doseTaken).toBeNull();
  });

  it("is gone when the history corrects the dose to skipped or open", async () => {
    for (const edit of [{ skipped: true }, { takenAt: null }]) {
      const { medId, id, slot, stock } = await takenAsTwo();
      expect((await eventPut(medId, id, edit)).status).toBe(200);
      expect((await rowOf(id)).doseTaken).toBeNull();
      expect(await stock()).toBe(STOCK);

      await eventPut(medId, id, {
        skipped: false,
        takenAt: slot.toISOString(),
      });
      expect((await rowOf(id)).takenAt).not.toBeNull();
      expect((await rowOf(id)).doseTaken).toBeNull();
    }
  });

  it("does not come back with a take on a row that still holds one", async () => {
    // A row skipped before the amount was cleared with it.
    for (const take of ["status", "slot", "history"] as const) {
      const { medId, id, slot } = await takenAsTwo();
      await getPrismaClient().medicationIntakeEvent.update({
        where: { id },
        data: { takenAt: null, skipped: true, doseTaken: "2 tablets" },
      });
      const res =
        take === "status"
          ? await statusPost({ intakeId: id, status: "taken" })
          : take === "slot"
            ? await perMedPost(medId, {
                skipped: false,
                scheduledFor: slot.toISOString(),
              })
            : await eventPut(medId, id, {
                skipped: false,
                takenAt: slot.toISOString(),
              });
      expect(res.status).toBeLessThan(300);
      const row = await rowOf(id);
      expect([take, row.skipped, row.doseTaken]).toEqual([take, false, null]);
    }
  });

  it("is not on the dose an undo opens again", async () => {
    const { medId, id, slot } = await takenAsTwo();
    expect((await eventDelete(medId, id)).status).toBeLessThan(300);
    const res = await perMedPost(medId, {
      skipped: false,
      scheduledFor: slot.toISOString(),
    });
    const next = ((await res.json()) as { data: { id: string } }).data;
    expect((await rowOf(next.id)).doseTaken).toBeNull();
  });

  it("stays through a corrected time, and a new one replaces it", async () => {
    const { medId, id, slot } = await takenAsTwo();
    const minute = new Date(slot.getTime() + 60_000).toISOString();
    expect((await eventPut(medId, id, { takenAt: minute })).status).toBe(200);
    expect((await rowOf(id)).doseTaken).toBe("2 tablets");

    await skipById(id);
    await perMedPost(medId, {
      skipped: false,
      scheduledFor: slot.toISOString(),
      doseTaken: "3 tablets",
    });
    expect((await rowOf(id)).doseTaken).toBe("3 tablets");
  });
});

describe("the supply of a dose skipped and taken again", () => {
  it("gets back what the take drew and gives what the plan says now", async () => {
    const { medId, id, stock } = await takenAsTwo();
    expect(await stock()).toBe(STOCK - 1);

    // The plan takes three from here on; the refund is still of the one.
    await getPrismaClient().medicationSchedule.updateMany({
      where: { medicationId: medId },
      data: { dose: "3 tablets", unitsPerDose: 3 },
    });
    await skipById(id);
    expect(await stock()).toBe(STOCK);

    await statusPost({ intakeId: id, status: "taken" });
    expect(await stock()).toBe(STOCK - 3);
  });
});
