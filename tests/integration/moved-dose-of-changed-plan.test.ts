/**
 * A plan counted from the last dose goes over to fixed days after today's dose
 * was taken, and the take is moved onto the slot of the new plan. The change
 * can be taken back at once, the phones learn of it, one that still holds the
 * old time adds no second dose, and Apple Health finds the same take.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { GET as syncGET } from "@/app/api/sync/changes/route";
import { callRoute } from "../kit/call-route";
import {
  at,
  clockOf,
  daily,
  fromLast,
  naming,
  onDays,
  run,
  start,
  type Journey,
  type Plan,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
});
afterEach(() => {
  vi.useRealTimers();
});

const weekly = fromLast(7, "09:00");
const fixed = onDays("MO,WE,FR", "09:00");

/** The takes of 8 July, a Wednesday: the time of each, and its dose. */
async function takes() {
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: { deletedAt: null, takenAt: { gte: at("8 00:00") } },
    orderBy: { takenAt: "asc" },
  });
  return rows.map(
    (r) => `${clockOf(r.takenAt)} for ${clockOf(r.scheduledFor)}`,
  );
}

async function send(j: Journey, now: string, entry: Record<string, unknown>) {
  vi.setSystemTime(at(now));
  const res = await callRoute(bulkPOST, {
    method: "POST",
    route: "/api/medications/intake/bulk",
    auth: j.auth,
    body: {
      entries: [{ medicationId: j.medicationId, skipped: false, ...entry }],
    },
  });
  expect(res.status).toBeLessThan(300);
}

const TIMES = ["8 08:05", "8 09:30", "8 21:30", "9 12:00", "10 09:30"];
const LATER = [...TIMES, "15 09:30", "16 12:00"];

/** What every surface asks for, and the doses in the history. */
async function seen(j: Journey, times: string[]) {
  const out: unknown[] = [];
  for (const now of times) {
    out.push([now, await j.asked(now)]);
    const { rows } = await j.history(now);
    out.push(
      rows.map((row) => [row.kind, row.at, row.status, row.intake?.takenAt]),
    );
  }
  return out;
}

describe("changed to fixed days and back at once", () => {
  const worlds: Array<[string, Plan[], Plan[], string[]]> = [
    ["a single plan", [weekly], [fixed], ["1 09:00"]],
    ["a later time", [weekly], [daily("20:00")], ["1 09:00"]],
    [
      "beside a daily plan",
      [daily("21:00"), weekly],
      [daily("21:00"), fixed],
      [...run("21:00", 1, 7), "1 09:00"],
    ],
  ];
  it.each(worlds)("is as if nothing was changed, %s", async (...world) => {
    const [, before, after, taken] = world;
    const still = await start(before, taken);
    await still.take("page", "8 07:57", "8 09:00");
    const expected = await seen(still, LATER);

    await truncateAllTables(prisma);
    const j = await start(before, taken);
    await j.take("page", "8 07:57", "8 09:00");
    await j.change("8 07:59", after);
    await j.change("8 08:00", before);
    expect(await seen(j, LATER)).toEqual(expected);
    expect(await takes()).toHaveLength(1);
  });

  it("and to fixed days once more asks for the dose no more", async () => {
    const j = await start([weekly], ["1 09:00"]);
    await j.take("page", "8 07:57", "8 09:00");
    for (const [when, plan] of [
      ["8 07:59", fixed],
      ["8 08:00", weekly],
      ["8 08:01", fixed],
    ] as const) {
      await j.change(when, [plan]);
    }
    for (const now of TIMES) {
      expect(naming(await j.asked(now), "8 09:00"), now).toEqual([]);
    }
    expect((await j.asked("10 09:30")).list).toBe("10 09:00");
    expect(await takes()).toEqual(["8 07:57 for 8 09:00"]);
  });
});

describe("a phone that knows the dose by its old time", () => {
  async function changed() {
    const j = await start([weekly], ["1 09:00"]);
    await send(j, "8 07:57", queued);
    const row = await prisma.medicationIntakeEvent.findFirstOrThrow({
      where: { takenAt: at("8 07:57") },
    });
    await j.change("8 07:59", [fixed]);
    return { j, row };
  }
  const queued = {
    idempotencyKey: "queued-dose-1",
    takenAt: at("8 07:57").toISOString(),
    scheduledFor: at("8 07:57").toISOString(),
  };
  const moved = ["8 07:57 for 8 09:00"];

  it("gets the new time with its next sync", async () => {
    const { j, row } = await changed();
    vi.setSystemTime(at("8 08:10"));
    const res = await callRoute<{
      changes: {
        intakes: {
          upserts: Array<Record<string, unknown>>;
          tombstones: Array<{ id: string }>;
        };
      };
    }>(syncGET, {
      method: "GET",
      route: "/api/sync/changes",
      auth: j.auth,
    });
    expect(res.status).toBe(200);
    const { upserts, tombstones } = res.data.changes.intakes;
    const mine = upserts.filter((r) => r.id === row.id);
    expect(mine).toHaveLength(1);
    expect(new Date(mine[0]!.scheduledFor as string)).toEqual(at("8 09:00"));
    expect(mine[0]!.syncVersion as number).toBeGreaterThan(row.syncVersion);
    expect(tombstones.map((t) => t.id)).not.toContain(row.id);
    const after = await prisma.medicationIntakeEvent.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(+after.updatedAt).toBeGreaterThan(+row.updatedAt);
  });

  it("repeats the request it was not answered for, one dose", async () => {
    const { j } = await changed();
    await send(j, "8 08:10", queued);
    expect(await takes()).toEqual(moved);
  });

  it("sends the same dose under another key, one dose", async () => {
    const { j } = await changed();
    await send(j, "8 08:10", { ...queued, idempotencyKey: "queued-dose-2" });
    expect(await takes()).toEqual(moved);
  });

  it.each(["8 07:57", "8 09:00"])(
    "sends the take only after the change, named %s",
    async (named) => {
      const j = await start([weekly], ["1 09:00"]);
      await j.change("8 07:59", [fixed]);
      await send(j, "8 08:10", {
        ...queued,
        scheduledFor: at(named).toISOString(),
      });
      expect(await takes()).toHaveLength(1);
      for (const now of TIMES) {
        expect(naming(await j.asked(now), "8 09:00"), now).toEqual([]);
      }
    },
  );
});

describe("Apple Health after the change", () => {
  /** The weekly plan on a medication read from there. */
  const fromHealth = async () => {
    const j = await start([weekly], ["1 09:00"]);
    await prisma.medication.update({
      where: { id: j.medicationId },
      data: {
        externalSource: "APPLE_HEALTH",
        externalId: "health-medication",
      },
    });
    return j;
  };

  it.each(["8 07:57", "8 07:59"])(
    "copies the same take, %s",
    async (copied) => {
      const j = await fromHealth();
      await j.take("page", "8 07:57", "8 09:00");
      await j.change("8 07:59", [fixed]);
      const takenAt = at(copied).toISOString();
      const copy = {
        source: "APPLE_HEALTH",
        externalId: "health-1",
        takenAt,
        scheduledFor: takenAt,
      };
      await send(j, "8 08:10", copy);
      await send(j, "8 08:20", copy);
      expect(await takes()).toEqual(["8 07:57 for 8 09:00"]);
      expect(
        await prisma.medicationIntakeEvent.count({
          where: { externalId: "health-1", deletedAt: null },
        }),
      ).toBe(1);
      expect((await j.asked("8 09:30")).list).toBe("10 09:00");
    },
  );

  it("had copied the take before it", async () => {
    const j = await fromHealth();
    const takenAt = at("8 07:57").toISOString();
    const copy = {
      source: "APPLE_HEALTH",
      externalId: "health-1",
      takenAt,
      scheduledFor: takenAt,
    };
    await send(j, "8 07:58", copy);
    await j.change("8 07:59", [fixed]);
    await send(j, "8 08:10", copy);
    expect(await takes()).toEqual(["8 07:57 for 8 09:00"]);
  });
});

it("files the move with the plan change", async () => {
  const j = await start([weekly], ["1 09:00"]);
  await j.take("page", "8 07:57", "8 09:00");
  // Stored on its own time, the way a plan counted from the last dose was.
  const taken = await prisma.medicationIntakeEvent.findFirstOrThrow({
    where: { takenAt: at("8 07:57") },
  });
  const row = await prisma.medicationIntakeEvent.update({
    where: { id: taken.id },
    data: { scheduledFor: at("8 07:57"), attributionSource: "AUTO" },
  });
  await j.change("8 07:59", [fixed]);
  const entry = await prisma.auditLog.findFirstOrThrow({
    where: { action: "medication.update" },
  });
  const details =
    typeof entry.details === "string"
      ? JSON.parse(entry.details)
      : entry.details;
  expect(details.dosesMovedByPlanChange).toEqual([
    {
      intakeId: row.id,
      from: row.scheduledFor.toISOString(),
      to: at("8 09:00").toISOString(),
    },
  ]);
});
