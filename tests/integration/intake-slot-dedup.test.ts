/**
 * Duplicate dose-slot cleanup against a real database.
 *
 * The nightly pass removes an open row whose slot another row holds, and
 * nothing else: a dose that was taken or deliberately skipped is neither
 * deleted nor moved, whatever the plan or the account's timezone became.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

// Discovery answers early without a queue; this one records what it is sent.
const { send } = vi.hoisted(() => ({ send: vi.fn(async () => "job-1") }));
vi.mock("@/lib/jobs/boss-instance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/jobs/boss-instance")>()),
  getGlobalBoss: () => ({ send }),
}));

import { getPrismaClient, truncateAllTables } from "./setup";

import {
  dedupeUserIntakeSlots,
  enqueueBootTimeIntakeSlotDedup,
} from "@/lib/medications/intake-slot-dedup";
import {
  applyCanonicalSlotWrite,
  resolveSlotInstantForWrite,
} from "@/lib/medications/scheduling/slot-upsert";
import { localHmAsUtc } from "@/lib/tz/local-day";

const TEST_USER_ID = "user-intake-slot-dedup";
const OTHER_USER_ID = "user-intake-slot-dedup-clean";

beforeEach(async () => {
  send.mockClear();
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  await prisma.user.create({
    data: {
      id: TEST_USER_ID,
      username: "intake-dedup",
      email: "intake-dedup@example.test",
      timezone: "Europe/Berlin",
    },
  });
  await prisma.user.create({
    data: {
      id: OTHER_USER_ID,
      username: "intake-dedup-clean",
      email: "intake-dedup-clean@example.test",
      timezone: "Europe/Berlin",
    },
  });
});

/**
 * Anchor every fixture on a fixed historical day so the slot instants
 * are deterministic regardless of when the suite runs. 2026-03-10 is a
 * non-DST-boundary weekday in Europe/Berlin.
 */
const DAY = new Date("2026-03-10T12:00:00.000Z");

async function createTwiceDailyMed(): Promise<string> {
  const prisma = getPrismaClient();
  const med = await prisma.medication.create({
    data: {
      userId: TEST_USER_ID,
      name: "Bisoprolol",
      dose: "2.5mg",
      active: true,
      schedules: {
        create: {
          windowStart: "07:00",
          windowEnd: "07:00",
          timesOfDay: ["07:00", "19:00"],
          daysOfWeek: null,
          scheduleType: "SCHEDULED",
        },
      },
    },
  });
  return med.id;
}

describe("intake-slot-dedup — duplicate slot collapse", () => {
  it("removes the open 07:00 row beside its take, leaves the take and 19:00 as they are", async () => {
    const prisma = getPrismaClient();
    const medId = await createTwiceDailyMed();

    const slot0700 = localHmAsUtc(DAY, "Europe/Berlin", 7, 0);
    const slot1900 = localHmAsUtc(DAY, "Europe/Berlin", 19, 0);

    // 07:00 pending REMINDER row (server-minted, canonical instant).
    const pending = await prisma.medicationIntakeEvent.create({
      data: {
        userId: TEST_USER_ID,
        medicationId: medId,
        scheduledFor: slot0700,
        takenAt: null,
        skipped: false,
        source: "REMINDER",
      },
    });
    // 07:00 taken API row, drifted +1 minute (the iOS-vs-server drift).
    const taken = await prisma.medicationIntakeEvent.create({
      data: {
        userId: TEST_USER_ID,
        medicationId: medId,
        scheduledFor: new Date(slot0700.getTime() + 60_000),
        takenAt: new Date(slot0700.getTime() + 60_000),
        skipped: false,
        source: "API",
      },
    });
    // Clean 19:00 pending row — no duplicate.
    const evening = await prisma.medicationIntakeEvent.create({
      data: {
        userId: TEST_USER_ID,
        medicationId: medId,
        scheduledFor: slot1900,
        takenAt: null,
        skipped: false,
        source: "REMINDER",
      },
    });

    const summary = await dedupeUserIntakeSlots(TEST_USER_ID);

    expect(summary.rowsSoftDeleted).toBe(1);

    // The take is exactly the row it was.
    expect(
      await prisma.medicationIntakeEvent.findUniqueOrThrow({
        where: { id: taken.id },
      }),
    ).toEqual(taken);

    // The open REMINDER row is soft-deleted, not removed.
    const loser = await prisma.medicationIntakeEvent.findUniqueOrThrow({
      where: { id: pending.id },
    });
    expect(loser.deletedAt).not.toBeNull();

    // The clean 19:00 row is untouched.
    const eveningRow = await prisma.medicationIntakeEvent.findUniqueOrThrow({
      where: { id: evening.id },
    });
    expect(eveningRow.deletedAt).toBeNull();
    expect(eveningRow.scheduledFor.toISOString()).toBe(slot1900.toISOString());
  });

  it("never collapses a PRN med's multiple rows", async () => {
    const prisma = getPrismaClient();
    const med = await prisma.medication.create({
      data: {
        userId: TEST_USER_ID,
        name: "Ibuprofen PRN",
        dose: "400mg",
        active: true,
        schedules: {
          create: {
            windowStart: "00:00",
            windowEnd: "00:00",
            timesOfDay: [],
            daysOfWeek: null,
            scheduleType: "PRN",
          },
        },
      },
    });

    // Two as-needed doses logged minutes apart — both must survive.
    const a = await prisma.medicationIntakeEvent.create({
      data: {
        userId: TEST_USER_ID,
        medicationId: med.id,
        scheduledFor: new Date("2026-03-10T09:00:00.000Z"),
        takenAt: new Date("2026-03-10T09:00:00.000Z"),
        skipped: false,
        source: "WEB",
      },
    });
    const b = await prisma.medicationIntakeEvent.create({
      data: {
        userId: TEST_USER_ID,
        medicationId: med.id,
        scheduledFor: new Date("2026-03-10T09:01:00.000Z"),
        takenAt: new Date("2026-03-10T09:01:00.000Z"),
        skipped: false,
        source: "WEB",
      },
    });

    const summary = await dedupeUserIntakeSlots(TEST_USER_ID);
    expect(summary.rowsSoftDeleted).toBe(0);

    const live = await prisma.medicationIntakeEvent.findMany({
      where: { userId: TEST_USER_ID, medicationId: med.id, deletedAt: null },
    });
    expect(live.map((r) => r.id).sort()).toEqual([a.id, b.id].sort());
  });

  it("is a no-op on a second run (idempotent)", async () => {
    const prisma = getPrismaClient();
    const medId = await createTwiceDailyMed();
    const slot0700 = localHmAsUtc(DAY, "Europe/Berlin", 7, 0);

    await prisma.medicationIntakeEvent.create({
      data: {
        userId: TEST_USER_ID,
        medicationId: medId,
        scheduledFor: slot0700,
        takenAt: null,
        skipped: false,
        source: "REMINDER",
      },
    });
    await prisma.medicationIntakeEvent.create({
      data: {
        userId: TEST_USER_ID,
        medicationId: medId,
        scheduledFor: new Date(slot0700.getTime() + 60_000),
        takenAt: new Date(slot0700.getTime() + 60_000),
        skipped: false,
        source: "API",
      },
    });

    const first = await dedupeUserIntakeSlots(TEST_USER_ID);
    expect(first.rowsSoftDeleted).toBe(1);

    const second = await dedupeUserIntakeSlots(TEST_USER_ID);
    expect(second.rowsSoftDeleted).toBe(0);

    const live = await prisma.medicationIntakeEvent.findMany({
      where: { userId: TEST_USER_ID, medicationId: medId, deletedAt: null },
    });
    expect(live).toHaveLength(1);
    expect(live[0]?.takenAt).not.toBeNull();
  });

  it("keeps a deliberate skip beside a take", async () => {
    const medId = await createTwiceDailyMed();
    const slot0700 = localHmAsUtc(DAY, "Europe/Berlin", 7, 0);
    await record(medId, slot0700, null, { skipped: true, source: "WEB" });
    const at = new Date(slot0700.getTime() + 30_000);
    await record(medId, at, at, { source: "API" });

    await expectRecordsUntouched(medId, 0);
  });
});

/** Store one dose row the way a write path leaves it. */
async function record(
  medicationId: string,
  scheduledFor: Date,
  takenAt: Date | null,
  over: { skipped?: boolean; source?: "WEB" | "API" | "REMINDER" } = {},
): Promise<void> {
  await getPrismaClient().medicationIntakeEvent.create({
    data: {
      userId: TEST_USER_ID,
      medicationId,
      scheduledFor,
      takenAt,
      skipped: false,
      source: "WEB",
      ...over,
    },
  });
}

/**
 * Run the pass and require every taken or skipped row back exactly as it was
 * stored, tombstone and sync version included, and `openRowsRemoved` open
 * rows gone.
 */
async function expectRecordsUntouched(
  medicationId: string,
  openRowsRemoved: number,
): Promise<void> {
  const answered = () =>
    getPrismaClient().medicationIntakeEvent.findMany({
      where: {
        medicationId,
        OR: [{ takenAt: { not: null } }, { skipped: true }],
      },
      orderBy: { id: "asc" },
    });
  const before = await answered();
  expect(before.length).toBeGreaterThan(0);

  const summary = await dedupeUserIntakeSlots(TEST_USER_ID);

  expect(await answered()).toEqual(before);
  expect(summary.rowsSoftDeleted).toBe(openRowsRemoved);
}

describe("intake-slot-dedup — a recorded dose is never touched", () => {
  /** A plan as the wizard stores it: the window spans first to last time. */
  async function createPlan(times: string[]): Promise<string> {
    const med = await getPrismaClient().medication.create({
      data: {
        userId: TEST_USER_ID,
        name: "Metformin",
        dose: "500mg",
        active: true,
        schedules: {
          create: {
            windowStart: times[0],
            windowEnd: times[times.length - 1],
            timesOfDay: times,
            daysOfWeek: null,
            scheduleType: "SCHEDULED",
          },
        },
      },
    });
    return med.id;
  }

  const berlin = (day: number, h: number, m = 0) =>
    localHmAsUtc(
      new Date(DAY.getTime() - day * 86_400_000),
      "Europe/Berlin",
      h,
      m,
    );

  it("keeps a full history taken three times a day after the plan went to twice", async () => {
    const medId = await createPlan(["08:00", "20:00"]);
    // Ten days under the old 08:00 / 14:00 / 20:00 plan, one dose skipped.
    for (let day = 0; day < 10; day++) {
      for (const h of [8, 14, 20]) {
        const slot = berlin(day, h);
        const skipped = day === 3 && h === 14;
        const takenAt = skipped ? null : new Date(slot.getTime() + 120_000);
        await record(medId, slot, takenAt, { skipped });
      }
    }
    await expectRecordsUntouched(medId, 0);
  });

  it("keeps a take outside every dose window, and the open slot beside it", async () => {
    const medId = await createPlan(["08:00", "20:00"]);
    const offPlan = berlin(0, 13, 10);
    await record(medId, berlin(0, 8), null, { source: "REMINDER" });
    await record(medId, offPlan, offPlan, { source: "API" });
    await expectRecordsUntouched(medId, 0);
  });

  it("keeps both takes near one slot and removes only its open row", async () => {
    const medId = await createPlan(["08:00", "20:00"]);
    await record(medId, berlin(0, 8), null, { source: "REMINDER" });
    for (const at of [berlin(0, 8, 20), berlin(0, 9, 10)]) {
      await record(medId, at, at, { source: "API" });
    }
    await expectRecordsUntouched(medId, 1);
  });

  it("keeps every dose after the account moved to another timezone", async () => {
    const medId = await createPlan(["08:00", "20:00"]);
    // 3 to 7 March: before New York's clock change on the 8th the two zones
    // are six hours apart, half the distance between the two doses.
    for (let day = 3; day < 8; day++) {
      for (const h of [8, 20]) {
        await record(medId, berlin(day, h), berlin(day, h, 5));
      }
    }
    await getPrismaClient().user.update({
      where: { id: TEST_USER_ID },
      data: { timezone: "America/New_York" },
    });
    await expectRecordsUntouched(medId, 0);
  });
});

describe("intake write path — multi-dose wide window does not collapse", () => {
  // The LIVE twice-daily-Ramipril regression, end-to-end through the
  // DB-backed slot resolver + the canonical-slot upsert: two distinct
  // same-day doses on an 08:00 / 20:00 schedule with a WIDE 08:00–22:00
  // window must land as TWO separate live rows, not collapse onto one.
  async function createWideWindowTwiceDailyMed(): Promise<string> {
    const prisma = getPrismaClient();
    const med = await prisma.medication.create({
      data: {
        userId: TEST_USER_ID,
        name: "Ramipril",
        dose: "5mg",
        active: true,
        schedules: {
          create: {
            windowStart: "08:00",
            windowEnd: "22:00", // wide window — the pre-fix overlap trigger
            timesOfDay: ["08:00", "20:00"],
            daysOfWeek: null,
            scheduleType: "SCHEDULED",
          },
        },
      },
    });
    return med.id;
  }

  it("resolves morning and evening writes to two distinct canonical slots and lands two rows", async () => {
    const prisma = getPrismaClient();
    const medId = await createWideWindowTwiceDailyMed();

    const morningWrite = new Date("2026-03-10T07:05:00.000Z"); // 08:05 CET
    const eveningWrite = new Date("2026-03-10T19:03:00.000Z"); // 20:03 CET

    const morningSlot = await resolveSlotInstantForWrite({
      userId: TEST_USER_ID,
      medicationId: medId,
      userTz: "Europe/Berlin",
      incoming: morningWrite,
      client: prisma,
    });
    const eveningSlot = await resolveSlotInstantForWrite({
      userId: TEST_USER_ID,
      medicationId: medId,
      userTz: "Europe/Berlin",
      incoming: eveningWrite,
      client: prisma,
    });

    expect(morningSlot).not.toBeNull();
    expect(eveningSlot).not.toBeNull();
    // The two doses must resolve to two distinct canonical slot instants.
    expect(morningSlot?.toISOString()).not.toBe(eveningSlot?.toISOString());
    expect(morningSlot?.toISOString()).toBe(
      localHmAsUtc(DAY, "Europe/Berlin", 8, 0).toISOString(),
    );
    expect(eveningSlot?.toISOString()).toBe(
      localHmAsUtc(DAY, "Europe/Berlin", 20, 0).toISOString(),
    );

    // Apply the morning taken write.
    const morningResult = await applyCanonicalSlotWrite({
      client: prisma,
      userId: TEST_USER_ID,
      medicationId: medId,
      canonicalSlot: morningSlot!,
      takenAt: morningWrite,
      skipped: false,
      isExplicitTaken: true,
      isExplicitSkip: false,
      idempotencyKey: null,
      createSource: "WEB",
    });
    expect(morningResult.outcome).toBe("inserted");

    // Apply the evening taken write — must NOT collapse onto the morning
    // slot (the bug) and must land as its own row.
    const eveningResult = await applyCanonicalSlotWrite({
      client: prisma,
      userId: TEST_USER_ID,
      medicationId: medId,
      canonicalSlot: eveningSlot!,
      takenAt: eveningWrite,
      skipped: false,
      isExplicitTaken: true,
      isExplicitSkip: false,
      idempotencyKey: null,
      createSource: "WEB",
    });
    expect(eveningResult.outcome).toBe("inserted");
    expect(eveningResult.noDowngradeNoOp).toBe(false);

    // Two distinct live rows, one per dose slot.
    const live = await prisma.medicationIntakeEvent.findMany({
      where: { userId: TEST_USER_ID, medicationId: medId, deletedAt: null },
      orderBy: { scheduledFor: "asc" },
    });
    expect(live).toHaveLength(2);
    expect(live[0]?.takenAt).not.toBeNull();
    expect(live[1]?.takenAt).not.toBeNull();
    expect(live[0]?.scheduledFor.toISOString()).toBe(
      localHmAsUtc(DAY, "Europe/Berlin", 8, 0).toISOString(),
    );
    expect(live[1]?.scheduledFor.toISOString()).toBe(
      localHmAsUtc(DAY, "Europe/Berlin", 20, 0).toISOString(),
    );
  });
});

describe("intake write path — defaulted-now midday does not back-fill the morning slot", () => {
  // The phantom morning-dose regression, end-to-end through the DB-backed
  // resolver: a bulk/sync entry that carries ONLY `takenAt` (no client
  // `scheduledFor`) around midday must NOT snap onto the 07:00 slot of a
  // 07:00 / 19:00 med and stamp it taken. With `instantIsExplicit:false`
  // the resolver returns null (PRN) so the morning slot stays untouched.
  it("a takenAt-only 12:30 write resolves to null and leaves the 07:00 slot untaken", async () => {
    const prisma = getPrismaClient();
    const medId = await createTwiceDailyMed();

    const slot0700 = localHmAsUtc(DAY, "Europe/Berlin", 7, 0);

    // Server-minted pending 07:00 reminder row — the row the phantom take
    // would have stamped.
    const pending = await prisma.medicationIntakeEvent.create({
      data: {
        userId: TEST_USER_ID,
        medicationId: medId,
        scheduledFor: slot0700,
        takenAt: null,
        skipped: false,
        source: "REMINDER",
      },
    });

    // Bulk/sync entry: no `scheduledFor`, only `takenAt` at 12:30 local
    // (10:30Z in CET). This mirrors `intake/bulk` defaulting the instant
    // to `takenAt` with `instantIsExplicit: entry.scheduledFor !== undefined`.
    const middayTakenAt = new Date("2026-03-10T11:30:00.000Z"); // 12:30 CET
    const canonicalSlot = await resolveSlotInstantForWrite({
      userId: TEST_USER_ID,
      medicationId: medId,
      userTz: "Europe/Berlin",
      incoming: middayTakenAt,
      instantIsExplicit: false,
      client: prisma,
    });

    // The defaulted-now write does NOT snap onto the far 07:00 slot.
    expect(canonicalSlot).toBeNull();

    // The 07:00 reminder row stays untaken — no phantom morning dose.
    const morning = await prisma.medicationIntakeEvent.findUniqueOrThrow({
      where: { id: pending.id },
    });
    expect(morning.takenAt).toBeNull();
    expect(morning.skipped).toBe(false);
    expect(morning.deletedAt).toBeNull();
  });

  it("an EXPLICIT scheduledFor:07:00 write still snaps onto the 07:00 slot", async () => {
    const prisma = getPrismaClient();
    const medId = await createTwiceDailyMed();
    const slot0700 = localHmAsUtc(DAY, "Europe/Berlin", 7, 0);

    const explicitWrite = new Date("2026-03-10T06:00:00.000Z"); // 07:00 CET
    const canonicalSlot = await resolveSlotInstantForWrite({
      userId: TEST_USER_ID,
      medicationId: medId,
      userTz: "Europe/Berlin",
      incoming: explicitWrite,
      instantIsExplicit: true,
      client: prisma,
    });
    expect(canonicalSlot?.toISOString()).toBe(slot0700.toISOString());
  });
});

describe("intake-slot-dedup — boot discovery scoping", () => {
  it("returns 0 when no user holds a duplicate pair", async () => {
    const prisma = getPrismaClient();
    const med = await prisma.medication.create({
      data: {
        userId: OTHER_USER_ID,
        name: "Clean med",
        dose: "1mg",
        active: true,
        schedules: {
          create: {
            windowStart: "08:00",
            windowEnd: "08:00",
            timesOfDay: ["08:00"],
            scheduleType: "SCHEDULED",
          },
        },
      },
    });
    // A single clean row, no duplicate.
    await prisma.medicationIntakeEvent.create({
      data: {
        userId: OTHER_USER_ID,
        medicationId: med.id,
        scheduledFor: localHmAsUtc(DAY, "Europe/Berlin", 8, 0),
        takenAt: null,
        skipped: false,
        source: "REMINDER",
      },
    });

    const result = await enqueueBootTimeIntakeSlotDedup();
    expect(result.error).toBeNull();
    expect(result.enqueued).toBe(0);

    // Per-user pass on the clean user is a no-op.
    const summary = await dedupeUserIntakeSlots(OTHER_USER_ID);
    expect(summary.rowsSoftDeleted).toBe(0);
  });

  it("enqueues an account with an open row beside a take, not one with two takes", async () => {
    const medId = await createTwiceDailyMed();
    const slot0700 = localHmAsUtc(DAY, "Europe/Berlin", 7, 0);
    const near = new Date(slot0700.getTime() + 60_000);
    await record(medId, slot0700, slot0700);
    await record(medId, near, near);
    expect(await enqueueBootTimeIntakeSlotDedup()).toEqual({
      enqueued: 0,
      skipped: 0,
      error: null,
    });

    // An open 19:00 row and a take a minute later.
    const slot1900 = localHmAsUtc(DAY, "Europe/Berlin", 19, 0);
    const late = new Date(slot1900.getTime() + 60_000);
    await record(medId, slot1900, null, { source: "REMINDER" });
    await record(medId, late, new Date(late.getTime() + 60_000));
    const found = await enqueueBootTimeIntakeSlotDedup();
    expect(found).toMatchObject({ enqueued: 1, error: null });
    expect(send).toHaveBeenLastCalledWith(
      "intake-slot-dedup",
      expect.objectContaining({ userId: TEST_USER_ID }),
      expect.anything(),
    );
    await expectRecordsUntouched(medId, 1);
  });
});
