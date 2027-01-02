/**
 * A dose pinned onto a slot (`forceSlotInstant`) is refused only when a take
 * the person recorded holds that slot. A skip, a missed dose and a dose the
 * server recorded on its own give way: the pin used to be refused there too,
 * the apps read the refusal as "already taken", and the dose was lost. The
 * three write paths follow the one rule (`holds-take.ts`), and the stock moves
 * once for the one dose that is left.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import type { Prisma } from "@/generated/prisma/client";
import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";
import {
  DAY_MS,
  TZ,
  eventPut,
  perMedPost,
  readLedger,
  statusPost,
} from "./medication-dose-state-fixtures";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));
vi.mock("next/headers", async () =>
  (await import("./medication-dose-state-fixtures")).nextHeadersMock(),
);

// 13:30 in Berlin; doses are due at 08:00 and 20:00.
const NOW = new Date("2026-11-21T12:30:00.000Z");
const MORNING = new Date("2026-11-21T07:00:00.000Z");
const TAKEN_AT = new Date("2026-11-21T12:20:00.000Z");
const HELD_AT = new Date("2026-11-21T07:02:00.000Z");
const STOCK = 10;

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Doses at 08:00 and 20:00, and the plans beside them. */
async function setup(
  besides: Prisma.MedicationScheduleCreateWithoutMedicationInput[] = [],
) {
  const prisma = getPrismaClient();
  const user = await prisma.user.create({
    data: {
      username: "pins",
      email: "pins@example.test",
      role: "USER",
      timezone: TZ,
    },
  });
  const session = await prisma.session.create({
    data: { userId: user.id, expiresAt: new Date(Date.now() + DAY_MS) },
  });
  cookieJar.set("healthlog_session", session.id);
  const since = new Date(Date.now() - 30 * DAY_MS);
  const med = await prisma.medication.create({
    data: {
      userId: user.id,
      name: "Ramipril",
      dose: "5 mg",
      active: true,
      startsOn: since,
      createdAt: since,
      schedules: {
        create: [
          {
            windowStart: "08:00",
            windowEnd: "08:00",
            timesOfDay: ["08:00", "20:00"],
            daysOfWeek: null,
            scheduleType: "SCHEDULED",
          },
          ...besides,
        ],
      },
    },
  });
  const item = await prisma.medicationInventoryItem.create({
    data: {
      userId: user.id,
      medicationId: med.id,
      unitsTotal: STOCK,
      unitsRemaining: STOCK,
      firstUseAt: since,
    },
  });
  return { userId: user.id, medId: med.id, itemId: item.id };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** A stored row; `consumed` takes its unit off the stock as the write did. */
async function store(
  s: Setup,
  row: {
    scheduledFor: Date;
    takenAt?: Date;
    skipped?: boolean;
    autoMissed?: boolean;
    autoRecorded?: boolean;
    takenVia?: "WEB" | "AUTO" | "INTEGRATION";
    deletedAt?: Date;
    attributionSource?: "USER_PIN";
  },
) {
  const prisma = getPrismaClient();
  const consumed = row.takenAt !== undefined;
  if (consumed) {
    await prisma.medicationInventoryItem.update({
      where: { id: s.itemId },
      data: { unitsRemaining: { decrement: 1 } },
    });
  }
  return prisma.medicationIntakeEvent.create({
    data: {
      userId: s.userId,
      medicationId: s.medId,
      source: "WEB",
      ...row,
      ...(consumed && {
        inventoryConsumption: [{ itemId: s.itemId, units: 1 }],
      }),
    },
  });
}

async function liveRows(s: Setup) {
  return getPrismaClient().medicationIntakeEvent.findMany({
    where: { medicationId: s.medId, deletedAt: null },
  });
}

async function stock(s: Setup) {
  const item =
    await getPrismaClient().medicationInventoryItem.findUniqueOrThrow({
      where: { id: s.itemId },
    });
  return Number(item.unitsRemaining);
}

async function bulk(entry: Record<string, unknown>) {
  const { POST } = await import("@/app/api/medications/intake/bulk/route");
  const res = await (POST as unknown as (r: NextRequest) => Promise<Response>)(
    new NextRequest("http://localhost/api/medications/intake/bulk", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ entries: [entry] }),
    }),
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    data: { entries: Array<Record<string, unknown>> };
  };
  return body.data.entries[0];
}

const PIN = {
  takenAt: TAKEN_AT.toISOString(),
  forceSlotInstant: MORNING.toISOString(),
};

/** Pin one take onto the morning slot; answers the origin it must carry. */
const WRITES = {
  "the single route": async (s: Setup) => {
    const res = await perMedPost(s.medId, PIN);
    expect(res.status).toBe(201);
    return "WEB";
  },
  "the batch": async (s: Setup) => {
    const entry = await bulk({ medicationId: s.medId, ...PIN });
    expect(entry).toMatchObject({
      status: "updated",
      slotInstant: MORNING.toISOString(),
    });
    return "APP";
  },
  "an edit": async (s: Setup) => {
    const extra = await store(s, {
      scheduledFor: TAKEN_AT,
      takenAt: TAKEN_AT,
      takenVia: "INTEGRATION",
    });
    const res = await eventPut(s.medId, extra.id, {
      forceSlotInstant: MORNING.toISOString(),
    });
    expect(res.status).toBe(200);
    return "INTEGRATION";
  },
};

const OPEN_OUTCOMES = {
  "a skip the person recorded": { skipped: true },
  "a missed dose": { autoMissed: true },
  "a missed dose kept as skipped": { skipped: true, autoMissed: true },
  "a dose skipped automatically": { skipped: true, autoRecorded: true },
  "a dose taken automatically": {
    takenAt: MORNING,
    autoRecorded: true,
    takenVia: "AUTO" as const,
  },
};

describe.each(Object.entries(WRITES))(
  "a take pinned by %s",
  (_route, write) => {
    it.each(Object.entries(OPEN_OUTCOMES))(
      "replaces %s",
      async (_name, held) => {
        const s = await setup();
        const open = await store(s, { scheduledFor: MORNING, ...held });
        const takenVia = await write(s);
        const rows = await liveRows(s);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          id: open.id,
          scheduledFor: MORNING,
          takenAt: TAKEN_AT,
          skipped: false,
          autoMissed: false,
          autoRecorded: false,
          takenVia,
          attributionSource: "USER_PIN",
        });
        expect(await stock(s)).toBe(STOCK - 1);
      },
    );
  },
);

describe("a slot that holds a take the person recorded", () => {
  const held = {
    scheduledFor: MORNING,
    takenAt: HELD_AT,
    takenVia: "INTEGRATION" as const,
  };
  const holder = {
    slotInstant: MORNING.toISOString(),
    takenAt: HELD_AT.toISOString(),
    takenVia: "INTEGRATION",
  };

  async function expectHeldTakeKept(s: Setup, others = 0) {
    const rows = await liveRows(s);
    expect(rows).toHaveLength(1 + others);
    expect(
      rows.find((r) => r.scheduledFor.getTime() === MORNING.getTime()),
    ).toMatchObject({ takenAt: HELD_AT, skipped: false });
    expect(await stock(s)).toBe(STOCK - 1 - others);
  }

  it("refuses another take on every route and names the one that holds it", async () => {
    const s = await setup();
    await store(s, held);
    const single = await perMedPost(s.medId, PIN);
    expect(single.status).toBe(422);
    expect(((await single.json()) as { meta: unknown }).meta).toMatchObject({
      errorCode: "medications.intake.force_slot.occupied",
      ...holder,
    });
    expect(await bulk({ medicationId: s.medId, ...PIN })).toMatchObject({
      status: "skipped",
      reason: "force_slot_occupied",
      ...holder,
    });
    await expectHeldTakeKept(s);

    const extra = await store(s, { scheduledFor: TAKEN_AT, takenAt: TAKEN_AT });
    // Pinned there, and moved there by the time of the correction alone.
    for (const edit of [
      { forceSlotInstant: MORNING.toISOString() },
      { takenAt: new Date(MORNING.getTime() + 60_000).toISOString() },
    ]) {
      const res = await eventPut(s.medId, extra.id, edit);
      expect(res.status).toBe(422);
      expect(((await res.json()) as { meta: unknown }).meta).toMatchObject({
        errorCode: "medications.intake.force_slot.occupied",
        ...holder,
      });
    }
    await expectHeldTakeKept(s, 1);
  });

  it("is never replaced by a skip", async () => {
    const s = await setup();
    await store(s, held);
    const skip = { skipped: true, forceSlotInstant: MORNING.toISOString() };
    // Both routes read a pin on a take only; a skip names its slot itself.
    const named = { ...skip, scheduledFor: MORNING.toISOString() };
    await perMedPost(s.medId, named);
    await bulk({ medicationId: s.medId, ...named });
    await expectHeldTakeKept(s);

    const extra = await store(s, { scheduledFor: TAKEN_AT, takenAt: TAKEN_AT });
    expect((await eventPut(s.medId, extra.id, skip)).status).toBe(422);
    await expectHeldTakeKept(s, 1);
  });

  it("answers the same take again as a repeat, to the millisecond", async () => {
    const s = await setup();
    await store(s, held);
    const same = { ...PIN, takenAt: HELD_AT.toISOString() };
    const again = await perMedPost(s.medId, same);
    expect(again.status).toBe(200);
    expect(await bulk({ medicationId: s.medId, ...same })).toMatchObject({
      status: "alreadyTaken",
    });
    const later = new Date(HELD_AT.getTime() + 1).toISOString();
    const other = await perMedPost(s.medId, { ...PIN, takenAt: later });
    expect(other.status).toBe(422);
    await expectHeldTakeKept(s);
  });
});

it("a deleted entry stays deleted and the pinned take gets a row of its own", async () => {
  const s = await setup();
  const gone = await store(s, {
    scheduledFor: MORNING,
    skipped: true,
    deletedAt: new Date("2026-11-21T09:00:00.000Z"),
  });
  expect((await perMedPost(s.medId, PIN)).status).toBe(201);
  const rows = await liveRows(s);
  expect(rows).toHaveLength(1);
  expect(rows[0].id).not.toBe(gone.id);
  const kept = await getPrismaClient().medicationIntakeEvent.findUniqueOrThrow({
    where: { id: gone.id },
  });
  expect(kept).toMatchObject({ takenAt: null, skipped: true });
  expect(kept.deletedAt).not.toBeNull();
  expect(await stock(s)).toBe(STOCK - 1);
});

it("two takes at once onto one skipped slot leave one dose and one unit gone", async () => {
  const s = await setup();
  await store(s, { scheduledFor: MORNING, skipped: true });
  const answers = await Promise.all(
    [0, 5].map(async (minutes) => {
      const takenAt = new Date(TAKEN_AT.getTime() - minutes * 60_000);
      const res = await perMedPost(s.medId, {
        ...PIN,
        takenAt: takenAt.toISOString(),
        idempotencyKey: `pin-${minutes}`,
      });
      const body = (await res.json()) as {
        data: { alreadyTaken?: boolean } | null;
        meta?: { errorCode?: string };
      };
      return { status: res.status, body, takenAt };
    }),
  );
  const won = answers.filter((a) => a.status === 201);
  expect(won).toHaveLength(1);
  const lost = answers.find((a) => a.status !== 201)!;
  expect(
    lost.body.data?.alreadyTaken === true ||
      lost.body.meta?.errorCode === "medications.intake.force_slot.occupied",
  ).toBe(true);
  const rows = await liveRows(s);
  expect(rows).toHaveLength(1);
  expect(rows[0].takenAt).toEqual(won[0].takenAt);
  expect(await stock(s)).toBe(STOCK - 1);
});

/**
 * A pin stored on its own instant reads as a dose let go of its slot. A take
 * at the very minute of the slot it is pinned to is an ordinary dose of that
 * slot, or the slot would read as missed beside an extra dose.
 */
describe("a take pinned at the minute of its slot", () => {
  const ON_THE_MINUTE = {
    takenAt: MORNING.toISOString(),
    forceSlotInstant: MORNING.toISOString(),
  };
  const lateTake = { takenAt: TAKEN_AT, takenVia: "WEB" as const };

  const writes: Array<[string, (s: Setup) => Promise<unknown>]> = [
    ["the single route", (s) => perMedPost(s.medId, ON_THE_MINUTE)],
    ["the batch", (s) => bulk({ medicationId: s.medId, ...ON_THE_MINUTE })],
    [
      "an edit that moves an extra dose",
      async (s) => {
        const extra = await store(s, { scheduledFor: TAKEN_AT, ...lateTake });
        return eventPut(s.medId, extra.id, ON_THE_MINUTE);
      },
    ],
    [
      "an edit of the dose on the slot",
      async (s) => {
        const late = await store(s, { scheduledFor: MORNING, ...lateTake });
        return eventPut(s.medId, late.id, ON_THE_MINUTE);
      },
    ],
    [
      "an edit that names the slot as scheduledFor",
      async (s) => {
        const late = await store(s, {
          scheduledFor: MORNING,
          attributionSource: "USER_PIN",
          ...lateTake,
        });
        return eventPut(s.medId, late.id, {
          takenAt: MORNING.toISOString(),
          scheduledFor: MORNING.toISOString(),
        });
      },
    ],
    [
      "the status route",
      async (s) => {
        const open = await store(s, { scheduledFor: MORNING });
        return statusPost({
          intakeId: open.id,
          status: "taken",
          ...ON_THE_MINUTE,
        });
      },
    ],
  ];

  it.each(writes)("counts for the slot through %s", async (_route, write) => {
    const s = await setup();
    await write(s);
    const today = (await readLedger(s.medId, MORNING)).filter(
      (r) => Math.abs(new Date(r.at).getTime() - MORNING.getTime()) < 60_000,
    );
    expect(today).toEqual([
      expect.objectContaining({ kind: "slot", status: "taken_on_time" }),
    ]);
    expect(await liveRows(s)).toHaveLength(1);
  });

  const weekly = {
    windowStart: "13:00",
    windowEnd: "13:00",
    timesOfDay: ["13:00"],
    rollingIntervalDays: 7,
  };
  it.each([
    [false, []],
    [true, []],
    [false, [weekly]],
    [true, [weekly]],
  ])(
    "an extra dose at that minute stays an extra dose, slot taken: %s, beside %j",
    async (slotTaken, besides) => {
      const s = await setup(besides);
      if (slotTaken) {
        await store(s, { scheduledFor: MORNING, takenAt: HELD_AT });
      }
      const res = await perMedPost(s.medId, {
        takenAt: MORNING.toISOString(),
        extraDose: true,
      });
      expect(res.status).toBe(201);
      // The extra dose stands a millisecond beside the slot.
      const onTheMinute = (await readLedger(s.medId, MORNING)).filter((r) => {
        const off = new Date(r.at).getTime() - MORNING.getTime();
        return off >= 0 && off < 1_000;
      });
      expect(onTheMinute.map((r) => r.kind).sort()).toEqual(["ad_hoc", "slot"]);
      expect(onTheMinute.find((r) => r.kind === "slot")?.status).toBe(
        slotTaken ? "taken_on_time" : "missed",
      );
      expect(
        (await liveRows(s)).filter((row) => row.takenAt !== null),
      ).toHaveLength(slotTaken ? 2 : 1);
    },
  );
});
