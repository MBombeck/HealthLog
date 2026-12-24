/**
 * The repair brings back what two retired passes removed and nothing a person
 * deleted. Neither pass left a list, so every condition that tells the two
 * apart is held here on its own: the same row with one of them changed stays
 * deleted.
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { Prisma } from "@/generated/prisma/client";
import { runRemovedRecordRepairForUser } from "@/lib/jobs/removed-record-repair";
import { getPrismaClient, truncateAllTables } from "./setup";

const USER_ID = "user-removed-records";
const MED_ID = "med-removed-records";
const prisma = () => getPrismaClient();

/** 03:31 in Berlin, inside the pass's hour, in summer (UTC+2). */
const PASS_RUN = new Date("2026-10-10T01:31:00.000Z");

beforeEach(async () => {
  await truncateAllTables(prisma());
  await prisma().user.create({
    data: {
      id: USER_ID,
      username: "removed-records",
      email: "removed-records@example.test",
      timezone: "Europe/Berlin",
    },
  });
  await prisma().medication.create({
    data: { id: MED_ID, userId: USER_ID, name: "Fixture", dose: "1" },
  });
});

describe("doses the nightly cleanup removed", () => {
  type Dose = Partial<Prisma.MedicationIntakeEventUncheckedCreateInput>;
  const dose = (at: string, over: Dose = {}) =>
    prisma().medicationIntakeEvent.create({
      data: {
        userId: USER_ID,
        medicationId: MED_ID,
        scheduledFor: new Date(at),
        takenAt: new Date(at),
        source: "WEB",
        ...over,
      },
    });
  /** The dose at noon the pass removed beside the one at eight it kept. */
  const removed = (over: Dose = {}) =>
    dose("2026-10-05T10:00:00Z", { deletedAt: PASS_RUN, ...over });
  const isLive = async (id: string) =>
    (await prisma().medicationIntakeEvent.findUniqueOrThrow({ where: { id } }))
      .deletedAt === null;

  it("come back, taken or skipped, once", async () => {
    await dose("2026-10-05T06:00:00Z");
    const noon = await removed();
    const evening = await dose("2026-10-05T16:00:00Z", {
      takenAt: null,
      skipped: true,
      deletedAt: PASS_RUN,
    });
    expect(await runRemovedRecordRepairForUser(USER_ID)).toEqual({
      dosesRestored: 2,
      stepDaysRestored: 0,
    });
    expect(await isLive(noon.id)).toBe(true);
    expect(await isLive(evening.id)).toBe(true);
    // The phone learns of it through the change feed.
    const row = await prisma().medicationIntakeEvent.findUniqueOrThrow({
      where: { id: noon.id },
    });
    expect(row.syncVersion).toBe(noon.syncVersion + 1);
    expect((await runRemovedRecordRepairForUser(USER_ID)).dosesRestored).toBe(
      0,
    );
  });

  it.each<[string, () => Promise<{ id: string }>]>([
    [
      "deleted by the person, which writes an audit entry",
      async () => {
        const row = await removed();
        await prisma().auditLog.create({
          data: {
            userId: USER_ID,
            action: "medication.intake.delete",
            details: JSON.stringify({ eventId: row.id, medicationId: MED_ID }),
            createdAt: new Date(PASS_RUN.getTime() + 400),
          },
        });
        return row;
      },
    ],
    [
      "deleted at another hour of the day",
      () => removed({ deletedAt: new Date("2026-10-10T09:31:00Z") }),
    ],
    [
      "reported gone by Apple Health",
      () => removed({ appleHealthDeletedAt: PASS_RUN }),
    ],
    ["mirrored from another app", () => removed({ externalId: "hk-1" })],
    [
      "put on its slot by the person",
      () => removed({ attributionSource: "USER_PIN" }),
    ],
    ["never answered", () => removed({ takenAt: null })],
    [
      "a second copy of the dose that stayed",
      () => dose("2026-10-05T06:01:00Z", { deletedAt: PASS_RUN }),
    ],
  ])("stay deleted when the dose was %s", async (_label, create) => {
    await dose("2026-10-05T06:00:00Z");
    const row = await create();
    expect((await runRemovedRecordRepairForUser(USER_ID)).dosesRestored).toBe(
      0,
    );
    expect(await isLive(row.id)).toBe(false);
  });

  it("stay deleted when no other dose lies near them", async () => {
    const row = await removed();
    expect((await runRemovedRecordRepairForUser(USER_ID)).dosesRestored).toBe(
      0,
    );
    expect(await isLive(row.id)).toBe(false);
  });

  it("stay deleted when the person has entered the dose again", async () => {
    await dose("2026-10-05T06:00:00Z");
    const row = await removed();
    await dose("2026-10-05T10:20:00Z");
    expect((await runRemovedRecordRepairForUser(USER_ID)).dosesRestored).toBe(
      0,
    );
    expect(await isLive(row.id)).toBe(false);
  });
});

describe("imported step days the consolidation folded", () => {
  const FOLDED_AT = new Date("2026-12-01T07:00:00.000Z");
  const step = (
    at: string,
    value: number,
    over: Partial<Prisma.MeasurementUncheckedCreateInput> = {},
  ) =>
    prisma().measurement.create({
      data: {
        userId: USER_ID,
        type: "ACTIVITY_STEPS",
        value,
        unit: "steps",
        source: "IMPORT",
        measuredAt: new Date(at),
        externalId: `import:${at}`,
        deletedAt: FOLDED_AT,
        ...over,
      },
    });
  const total = (value: number) =>
    step("2026-11-30T11:00:00Z", value, {
      source: "MANUAL",
      externalId: "stats:HKQuantityTypeIdentifierStepCount:2026-11-30",
      createdAt: FOLDED_AT,
      deletedAt: null,
    });
  const liveValues = async () =>
    (
      await prisma().measurement.findMany({
        where: { userId: USER_ID, deletedAt: null },
        orderBy: [{ measuredAt: "asc" }],
      })
    ).map((row) => row.value);

  it("are the imported rows again, without the total", async () => {
    await step("2026-11-30T08:00:00Z", 1200);
    await step("2026-11-30T15:00:00Z", 2300);
    await total(3500);
    expect(await runRemovedRecordRepairForUser(USER_ID)).toEqual({
      dosesRestored: 0,
      stepDaysRestored: 1,
    });
    expect(await liveValues()).toEqual([1200, 2300]);
    expect(
      (await runRemovedRecordRepairForUser(USER_ID)).stepDaysRestored,
    ).toBe(0);
  });

  it.each<[string, () => Promise<unknown>]>([
    [
      "the total is more than their sum",
      async () => {
        await step("2026-11-30T08:00:00Z", 1200);
        await total(3500);
      },
    ],
    [
      "a reading typed in by hand went into it",
      async () => {
        await step("2026-11-30T08:00:00Z", 1200);
        await step("2026-11-30T15:00:00Z", 2300, { source: "MANUAL" });
        await total(3500);
      },
    ],
    [
      "the person deleted a row at that moment",
      async () => {
        await step("2026-11-30T08:00:00Z", 3500, {
          deletedByPersonAt: FOLDED_AT,
        });
        await total(3500);
      },
    ],
    [
      "they were deleted at another time",
      async () => {
        await step("2026-11-30T08:00:00Z", 3500, {
          deletedAt: new Date("2026-12-02T07:00:00Z"),
        });
        await total(3500);
      },
    ],
  ])("stay folded when %s", async (_label, seed) => {
    await seed();
    expect(
      (await runRemovedRecordRepairForUser(USER_ID)).stepDaysRestored,
    ).toBe(0);
    expect(await liveValues()).toEqual([3500]);
  });
});
