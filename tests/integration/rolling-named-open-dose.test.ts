/**
 * A plan counted from the last take ("every 7 days"), and the dose it has
 * open. A client names that dose by its slot; the name has to hold at every
 * lateness, and still after the dose was recorded: a second phone that has
 * not heard of the first take names the same dose, not another one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";

import { callRoute } from "../kit/call-route";
import { makeMedication, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

const prisma = getPrismaClient();
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const FIRST = new Date("2026-11-02T08:00:00.000Z");
const DUE = new Date(FIRST.getTime() + 7 * DAY);

beforeEach(() => truncateAllTables(prisma));
afterEach(() => {
  vi.useRealTimers();
});

type Route = "single" | "bulk";

/** `reminded`: the reminder worker has left its row on the open dose. */
async function setup(clock: Date, reminded = false) {
  vi.useFakeTimers({ now: clock, toFake: ["Date"] });
  const user = await makeUser({ timezone: "UTC" });
  const auth = await makeSession(user);
  const medication = await makeMedication(
    user,
    { createdAt: new Date("2026-11-01T00:00:00.000Z") },
    [
      {
        windowStart: "08:00",
        windowEnd: "08:00",
        timesOfDay: ["08:00"],
        scheduleType: "SCHEDULED",
        rollingIntervalDays: 7,
      },
    ],
  );
  await prisma.medicationIntakeEvent.create({
    data: {
      userId: user.id,
      medicationId: medication.id,
      scheduledFor: FIRST,
      takenAt: FIRST,
      source: "WEB",
    },
  });
  if (reminded) {
    await prisma.medicationIntakeEvent.create({
      data: {
        userId: user.id,
        medicationId: medication.id,
        scheduledFor: DUE,
        source: "REMINDER",
      },
    });
  }
  return { auth, medication };
}

async function post(
  route: Route,
  ctx: Awaited<ReturnType<typeof setup>>,
  body: Record<string, string>,
): Promise<number> {
  const res =
    route === "single"
      ? await callRoute(intakePOST, {
          method: "POST",
          route: "/api/medications/{id}/intake",
          params: { id: ctx.medication.id },
          body: { skipped: false, ...body },
          auth: ctx.auth,
        })
      : await callRoute(bulkPOST, {
          method: "POST",
          route: "/api/medications/intake/bulk",
          body: { entries: [{ medicationId: ctx.medication.id, ...body }] },
          auth: ctx.auth,
        });
  return res.status;
}

const takes = async (medicationId: string) =>
  (
    await prisma.medicationIntakeEvent.findMany({
      where: { medicationId, deletedAt: null, takenAt: { gt: FIRST } },
      orderBy: { takenAt: "asc" },
      select: { takenAt: true },
    })
  ).map((row) => row.takenAt);

const LATE = [-1, 0.1, 1, 2, 3, 3.6, 4, 5, 6, 9];
const cases = LATE.flatMap((late) => [
  { late, reminded: false },
  { late, reminded: true },
]);

describe.each<Route>(["single", "bulk"])("%s route", (route) => {
  it.each(cases)(
    "one dose named by two phones is one take: $late days late, reminded $reminded",
    async ({ late, reminded }) => {
      const takenAt = new Date(DUE.getTime() + late * DAY);
      const ctx = await setup(takenAt, reminded);
      const named = { scheduledFor: DUE.toISOString() };
      await post(route, ctx, {
        ...named,
        takenAt: takenAt.toISOString(),
        idempotencyKey: `one-${route}`,
      });
      expect(await takes(ctx.medication.id)).toEqual([takenAt]);

      const later = new Date(takenAt.getTime() + 3 * HOUR);
      vi.setSystemTime(later);
      await post(route, ctx, {
        ...named,
        takenAt: later.toISOString(),
        idempotencyKey: `two-${route}`,
      });
      expect(await takes(ctx.medication.id)).toEqual([takenAt]);
    },
  );

  it("two takes that name no dose stay two", async () => {
    const takenAt = new Date(DUE.getTime() + 2 * DAY);
    const ctx = await setup(takenAt);
    await post(route, ctx, {
      takenAt: takenAt.toISOString(),
      idempotencyKey: `a-${route}`,
    });
    const next = new Date(takenAt.getTime() + 7 * DAY);
    vi.setSystemTime(next);
    await post(route, ctx, {
      takenAt: next.toISOString(),
      idempotencyKey: `b-${route}`,
    });
    expect(await takes(ctx.medication.id)).toHaveLength(2);
  });
});

describe.each<Route>(["single", "bulk"])("%s route, pinned", (route) => {
  it.each(cases.filter(({ late }) => late > 0))(
    "the form records the open dose: $late days late, reminded $reminded",
    async ({ late, reminded }) => {
      const takenAt = new Date(DUE.getTime() + late * DAY);
      const ctx = await setup(takenAt, reminded);
      const pin = { forceSlotInstant: DUE.toISOString() };
      await post(route, ctx, {
        ...pin,
        takenAt: takenAt.toISOString(),
        idempotencyKey: `one-${route}`,
      });
      expect(await takes(ctx.medication.id)).toEqual([takenAt]);
      // No row stays behind to be reminded of or counted as missed.
      expect(
        await prisma.medicationIntakeEvent.count({
          where: { medicationId: ctx.medication.id, takenAt: null },
        }),
      ).toBe(0);
    },
  );

  it("still refuses an instant that is no dose of the plan", async () => {
    const takenAt = new Date(DUE.getTime() + 2 * DAY);
    const ctx = await setup(takenAt);
    await post(route, ctx, {
      forceSlotInstant: new Date(DUE.getTime() - 3 * DAY).toISOString(),
      takenAt: takenAt.toISOString(),
      idempotencyKey: `none-${route}`,
    });
    expect(await takes(ctx.medication.id)).toEqual([]);
  });
});
