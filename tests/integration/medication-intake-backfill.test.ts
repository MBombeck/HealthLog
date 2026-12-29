/**
 * `GET` / `POST /api/medications/{id}/intake/backfill` against Postgres:
 *
 *   - the preview lists the open doses of the range, and the confirm records
 *     exactly those, each at its scheduled time;
 *   - a second confirm records nothing, and stock moves once per dose;
 *   - an already taken or skipped dose is left alone;
 *   - the doses then read as taken in the dose history (the compliance
 *     ledger), not as missed;
 *   - another user's medication answers 404 and nothing is written.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";
import { DAY_MS, TZ, readLedger } from "./medication-dose-state-fixtures";

vi.mock("next/headers", async () =>
  (await import("./medication-dose-state-fixtures")).nextHeadersMock(),
);

// Saturday 21 November 2026, 11:00 in Berlin.
const NOW = new Date("2026-11-21T10:00:00.000Z");
const RANGE = { from: "2026-11-15", to: "2026-11-21" };

type Handler = (
  r: NextRequest,
  c: { params: Promise<Record<string, string>> },
) => Promise<Response>;

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

let counter = 0;

async function seedUser() {
  const prisma = getPrismaClient();
  const s = `backfill-${counter++}`;
  const user = await prisma.user.create({
    data: {
      username: s,
      email: `${s}@example.test`,
      role: "USER",
      timezone: TZ,
    },
  });
  return user;
}

async function signIn(userId: string) {
  const session = await getPrismaClient().session.create({
    data: { userId, expiresAt: new Date(Date.now() + DAY_MS) },
  });
  cookieJar.set("healthlog_session", session.id);
}

async function seedMedication(
  userId: string,
  opts: {
    time?: string;
    rollingIntervalDays?: number;
    startedAt?: Date;
    startsOn?: Date;
  } = {},
) {
  const prisma = getPrismaClient();
  const time = opts.time ?? "08:00";
  const started = opts.startedAt ?? new Date(Date.now() - 60 * DAY_MS);
  const med = await prisma.medication.create({
    data: {
      userId,
      name: "Ramipril",
      dose: "5 mg",
      active: true,
      unitsPerDose: 1,
      startsOn: opts.startsOn ?? started,
      createdAt: started,
      schedules: {
        create: {
          windowStart: time,
          windowEnd: time,
          timesOfDay: [time],
          rollingIntervalDays: opts.rollingIntervalDays ?? null,
          scheduleType: "SCHEDULED",
        },
      },
    },
  });
  await prisma.medicationInventoryItem.create({
    data: {
      userId,
      medicationId: med.id,
      state: "IN_USE",
      containerType: "BOTTLE",
      unitsTotal: 30,
      unitsRemaining: 30,
      firstUseAt: new Date(NOW.getTime() - 30 * DAY_MS),
      createdAt: started,
    },
  });
  return med;
}

/** 08:00 Berlin (winter) of a local day. */
const slotOf = (day: string) => new Date(`${day}T07:00:00.000Z`);

async function preview(medId: string, range = RANGE) {
  const { GET } =
    await import("@/app/api/medications/[id]/intake/backfill/route");
  const res = await (GET as unknown as Handler)(
    new NextRequest(
      `http://localhost/api/medications/${medId}/intake/backfill?${new URLSearchParams(range)}`,
    ),
    { params: Promise.resolve({ id: medId }) },
  );
  return {
    status: res.status,
    body: (await res.json()) as {
      data: {
        count: number;
        stockUnits: number | null;
        slots: { slotInstant: string; dayKey: string }[];
      } | null;
      meta?: { errorCode?: string };
    },
  };
}

async function confirm(medId: string, body: unknown = RANGE) {
  const { POST } =
    await import("@/app/api/medications/[id]/intake/backfill/route");
  const res = await (POST as unknown as Handler)(
    new NextRequest(
      `http://localhost/api/medications/${medId}/intake/backfill`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    ),
    { params: Promise.resolve({ id: medId }) },
  );
  return {
    status: res.status,
    body: (await res.json()) as {
      data: {
        recorded: number;
        alreadyTaken: number;
        refused: number;
        slots: string[];
      } | null;
    },
  };
}

async function stock(medId: string) {
  const item = await getPrismaClient().medicationInventoryItem.findFirstOrThrow(
    { where: { medicationId: medId } },
  );
  return Number(item.unitsRemaining);
}

describe("log past doses over a range", () => {
  it("previews the open doses and records each at its scheduled time, once", async () => {
    const user = await seedUser();
    await signIn(user.id);
    const med = await seedMedication(user.id);
    const prisma = getPrismaClient();
    // Taken on the 20th, skipped on the 19th: neither is open.
    await prisma.medicationIntakeEvent.create({
      data: {
        userId: user.id,
        medicationId: med.id,
        scheduledFor: slotOf("2026-11-20"),
        takenAt: new Date("2026-11-20T07:10:00.000Z"),
        skipped: false,
        source: "WEB",
      },
    });
    await prisma.medicationIntakeEvent.create({
      data: {
        userId: user.id,
        medicationId: med.id,
        scheduledFor: slotOf("2026-11-19"),
        takenAt: null,
        skipped: true,
        source: "WEB",
      },
    });

    const before = await preview(med.id);
    expect(before.status).toBe(200);
    const open = ["15", "16", "17", "18", "21"].map((d) => `2026-11-${d}`);
    expect(before.body.data!.count).toBe(5);
    expect(before.body.data!.stockUnits).toBe(5);
    expect(before.body.data!.slots.map((s) => s.dayKey)).toEqual(open);

    const first = await confirm(med.id);
    expect(first.status).toBe(200);
    expect(first.body.data!.recorded).toBe(5);
    expect(first.body.data!.slots).toEqual(
      open.map((d) => slotOf(d).toISOString()),
    );
    expect(await stock(med.id)).toBe(25);

    const rows = await prisma.medicationIntakeEvent.findMany({
      where: { medicationId: med.id, deletedAt: null },
      orderBy: { scheduledFor: "asc" },
    });
    // One row per slot, the five new ones taken at their own slot time.
    expect(rows).toHaveLength(7);
    for (const day of open) {
      const row = rows.find(
        (r) => r.scheduledFor.getTime() === slotOf(day).getTime(),
      );
      expect(row?.takenAt?.toISOString()).toBe(slotOf(day).toISOString());
      expect(row?.skipped).toBe(false);
    }
    expect(
      rows.find(
        (r) => r.scheduledFor.getTime() === slotOf("2026-11-19").getTime(),
      )?.skipped,
    ).toBe(true);

    // The compliance ledger reads them as taken, not missed.
    const ledger = await readLedger(med.id, slotOf("2026-11-15"));
    const slots = ledger.filter(
      (r) => r.kind === "slot" && r.at >= slotOf("2026-11-15").toISOString(),
    );
    expect(slots.filter((r) => r.status === "missed")).toEqual([]);

    // Again: nothing open, nothing written, no stock moved.
    const again = await confirm(med.id);
    expect(again.body.data!.recorded).toBe(0);
    expect(await stock(med.id)).toBe(25);
    expect(
      await prisma.medicationIntakeEvent.count({
        where: { medicationId: med.id, deletedAt: null },
      }),
    ).toBe(7);
    expect((await preview(med.id)).body.data!.count).toBe(0);

    const audit = await prisma.auditLog.findMany({
      where: { userId: user.id, action: "medication.intake.backfill" },
    });
    expect(audit).toHaveLength(2);
  });

  it("records each dose once when two confirms race", async () => {
    const user = await seedUser();
    await signIn(user.id);
    const med = await seedMedication(user.id);
    const [a, b] = await Promise.all([confirm(med.id), confirm(med.id)]);
    expect(a.body.data!.recorded + b.body.data!.recorded).toBe(7);
    expect(await stock(med.id)).toBe(23);
    expect(
      await getPrismaClient().medicationIntakeEvent.count({
        where: {
          medicationId: med.id,
          deletedAt: null,
          takenAt: { not: null },
        },
      }),
    ).toBe(7);
  });

  it("answers 404 for another user's medication and writes nothing", async () => {
    const owner = await seedUser();
    const med = await seedMedication(owner.id);
    const other = await seedUser();
    await signIn(other.id);

    expect((await preview(med.id)).status).toBe(404);
    expect((await confirm(med.id)).status).toBe(404);
    expect(
      await getPrismaClient().medicationIntakeEvent.count({
        where: { medicationId: med.id },
      }),
    ).toBe(0);
    expect(await stock(med.id)).toBe(30);
  });

  it("refuses a range that ends after today or runs over 90 days", async () => {
    const user = await seedUser();
    await signIn(user.id);
    const med = await seedMedication(user.id);
    const future = await preview(med.id, {
      from: "2026-11-20",
      to: "2026-11-22",
    });
    expect(future.status).toBe(422);
    expect(future.body.meta?.errorCode).toBe("backfill.range.future");
    const long = await confirm(med.id, {
      from: "2026-08-01",
      to: "2026-11-21",
    });
    expect(long.status).toBe(422);
    // The body names days only; any other field is refused.
    const extra = await confirm(med.id, { ...RANGE, userId: "someone-else" });
    expect(extra.status).toBe(422);
  });

  it("fills a rolling cadence once: no second row on a slot, nothing on a second run", async () => {
    const user = await seedUser();
    await signIn(user.id);
    // Every third day; each take re-anchors the grid on its own instant.
    const med = await seedMedication(user.id, {
      rollingIntervalDays: 3,
      startedAt: new Date(NOW.getTime() - 20 * DAY_MS),
    });
    // The grid runs from the last take; the days since are unlogged.
    await getPrismaClient().medicationIntakeEvent.create({
      data: {
        userId: user.id,
        medicationId: med.id,
        scheduledFor: slotOf("2026-11-07"),
        takenAt: slotOf("2026-11-07"),
        skipped: false,
        source: "WEB",
      },
    });
    const range = { from: "2026-11-08", to: "2026-11-21" };
    const before = await preview(med.id, range);
    expect(before.status).toBe(200);
    // Every third day after the take of the 7th, the whole gap at once.
    expect(before.body.data!.slots.map((s) => s.dayKey)).toEqual([
      "2026-11-10",
      "2026-11-13",
      "2026-11-16",
      "2026-11-19",
    ]);

    const first = await confirm(med.id, range);
    expect(first.status).toBe(200);
    expect(first.body.data!.recorded).toBe(before.body.data!.count);
    expect(first.body.data!.slots).toEqual(
      before.body.data!.slots.map((s) => s.slotInstant),
    );

    const rows = await getPrismaClient().medicationIntakeEvent.findMany({
      where: { medicationId: med.id, deletedAt: null },
    });
    // One live row per instant, each taken on its own slot: the earlier
    // take and one per recorded dose, nothing more.
    const instants = rows.map((r) => r.scheduledFor.getTime());
    expect(new Set(instants).size).toBe(rows.length);
    expect(rows).toHaveLength(first.body.data!.recorded + 1);
    for (const row of rows) {
      expect(row.takenAt?.getTime()).toBe(row.scheduledFor.getTime());
    }

    const again = await confirm(med.id, range);
    expect(again.body.data!.recorded).toBe(0);
    expect((await preview(med.id, range)).body.data!.count).toBe(0);
    expect(await stock(med.id)).toBe(30 - first.body.data!.recorded);
  });

  it.each([
    // 25 October: 02:30 happens twice (clocks go back at 03:00).
    {
      label: "autumn",
      now: "2026-10-27T10:00:00.000Z",
      from: "2026-10-24",
      to: "2026-10-26",
    },
    // 29 March: 02:30 never happens (clocks go forward at 02:00).
    {
      label: "spring",
      now: "2026-03-31T10:00:00.000Z",
      from: "2026-03-28",
      to: "2026-03-30",
    },
  ])(
    "records one 02:30 dose per day across the $label change",
    async ({ now, from, to }) => {
      vi.setSystemTime(new Date(now));
      const user = await seedUser();
      await signIn(user.id);
      const med = await seedMedication(user.id, {
        time: "02:30",
        startedAt: new Date(Date.parse(now) - 30 * DAY_MS),
      });
      const range = { from, to };
      const before = await preview(med.id, range);
      expect(before.status).toBe(200);
      expect(before.body.data!.slots.map((s) => s.dayKey)).toEqual([
        from,
        before.body.data!.slots[1]!.dayKey,
        to,
      ]);
      expect(new Set(before.body.data!.slots.map((s) => s.dayKey)).size).toBe(
        3,
      );

      const first = await confirm(med.id, range);
      expect(first.body.data!.recorded).toBe(3);
      const again = await confirm(med.id, range);
      expect(again.body.data!.recorded).toBe(0);
      expect(
        await getPrismaClient().medicationIntakeEvent.count({
          where: { medicationId: med.id, deletedAt: null },
        }),
      ).toBe(3);
    },
  );

  it("offers nothing before the medication started", async () => {
    const user = await seedUser();
    await signIn(user.id);
    const start = new Date("2026-11-18T00:00:00.000Z");
    const med = await seedMedication(user.id, {
      startedAt: new Date("2026-11-17T23:00:00.000Z"),
      startsOn: start,
    });
    const range = { from: "2026-11-10", to: "2026-11-21" };
    const before = await preview(med.id, range);
    expect(before.status).toBe(200);
    expect(before.body.data!.slots.map((s) => s.dayKey)).toEqual([
      "2026-11-18",
      "2026-11-19",
      "2026-11-20",
      "2026-11-21",
    ]);
    const first = await confirm(med.id, range);
    expect(first.body.data!.recorded).toBe(4);
    const earliest = await getPrismaClient().medicationIntakeEvent.findFirst({
      where: { medicationId: med.id },
      orderBy: { scheduledFor: "asc" },
    });
    expect(earliest?.scheduledFor.toISOString()).toBe(
      slotOf("2026-11-18").toISOString(),
    );
  });
});
