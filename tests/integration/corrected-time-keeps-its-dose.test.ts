/**
 * A corrected time keeps the dose the take answered. Beside another plan
 * counted from the last dose, 09:05 put right to 09:02 went to that plan's
 * dose of days before, and the dose just taken was asked for again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import {
  DELETE as eventDELETE,
  PUT as eventPUT,
} from "@/app/api/medications/[id]/intake/[eventId]/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { POST as statusPOST } from "@/app/api/medications/intake/route";
import { buildMedicationsList } from "@/lib/medications/list-read";
import { callRoute } from "../kit/call-route";
import { makeMedication, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const TZ = "Europe/Berlin";
/** A local time in July 2026. */
const at = (day: number, time: string) =>
  new Date(`2026-07-${String(day).padStart(2, "0")}T${time}:00+02:00`);
const DUE = at(4, "09:00");
const NEXT = at(7, "09:00");

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

const plan = (time: string, rollingIntervalDays: number | null) => ({
  windowStart: time,
  windowEnd: time,
  timesOfDay: [time],
  rollingIntervalDays,
});

/** `own` (every 3 days at 09:00) beside `other`, the doses of the 1st taken. */
async function world(other: ReturnType<typeof plan>, own = plan("09:00", 3)) {
  vi.setSystemTime(at(1, "00:00"));
  const user = await makeUser({ timezone: TZ });
  const auth = await makeSession(user);
  const { id } = await makeMedication(
    user,
    { startsOn: at(1, "02:00"), createdAt: at(1, "00:00") },
    [own, other],
  );
  const row = () =>
    getPrismaClient().medicationIntakeEvent.findFirstOrThrow({
      where: { medicationId: id, deletedAt: null, takenAt: { not: null } },
      orderBy: { updatedAt: "desc" },
    });
  const take = async (now: Date, scheduledFor?: Date, over = {}) => {
    vi.setSystemTime(now);
    const { status } = await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id },
      auth,
      body: {
        takenAt: now.toISOString(),
        skipped: false,
        scheduledFor: scheduledFor?.toISOString(),
        ...over,
      },
    });
    expect(status).toBe(201);
  };
  /** Changes the take recorded last, `now` minutes after everything. */
  const correct = async (now: Date, takenAt: Date, isMoved = false) => {
    const { id: eventId } = await row();
    vi.setSystemTime(now);
    const { status } = await callRoute(eventPUT, {
      method: "PUT",
      route: "/api/medications/{id}/intake/{eventId}",
      params: { id, eventId },
      auth,
      body: { takenAt: takenAt.toISOString() },
    });
    expect(status).toBe(200);
    const after = await row();
    // An extra dose can stand a millisecond beside the minute of a plan.
    expect(Math.abs(+after.takenAt! - +takenAt)).toBeLessThan(2);
    expect(after).toMatchObject({
      // A row put on another instant is a new one there.
      ...(!isMoved && { id: eventId }),
    });
  };
  const next = async () => {
    const list = await buildMedicationsList(user.id, TZ);
    return new Date(list[0]!.nextDueAt as string);
  };
  for (const [time] of [own.timesOfDay, other.timesOfDay]) {
    await take(at(1, time!), at(1, time!));
  }
  return { id, auth, take, correct, next, row };
}

const OTHERS = [plan("10:00", 7), plan("15:00", 7), plan("08:00", 7)];

describe.each(OTHERS)("beside every 7 days at $windowStart", (other) => {
  it.each([
    ["minutes earlier", "09:05", at(4, "09:02")],
    ["before it was due", "09:05", at(4, "08:20")],
    ["hours later", "09:05", at(4, "14:00")],
    ["to the day before", "09:05", at(3, "21:30")],
    ["back over midnight", "09:05", at(3, "23:50")],
    ["to the day after", "09:05", at(5, "10:00")],
    ["by a late take", "17:00", at(4, "16:40")],
  ])("%s", async (_how, time, corrected) => {
    for (const named of [DUE, undefined]) {
      // Eight hours late, a take that names no dose is not surely this one.
      if (!named && time === "17:00") continue;
      await truncateAllTables(getPrismaClient());
      const w = await world(other);
      await w.take(at(4, time), named);
      expect(await w.next()).toEqual(NEXT);
      const now = at(5, "12:00");
      await w.correct(now, corrected);
      const day = Number(
        corrected.toLocaleDateString("en-GB", { timeZone: TZ, day: "numeric" }),
      );
      // Counted on from the day it was taken; the other one is due on the 8th.
      const second = at(8, other.windowStart);
      const own = at(day + 3, "09:00");
      expect(await w.next()).toEqual(own < second ? own : second);
      expect((await w.row()).scheduledFor).toEqual(DUE);
    }
  });

  it("twice in a row, and after the take was undone", async () => {
    const w = await world(other);
    await w.take(at(4, "09:05"), DUE);
    await w.correct(at(4, "09:10"), at(4, "09:02"));
    await w.correct(at(4, "09:11"), at(4, "08:55"));
    await w.correct(at(4, "09:12"), at(4, "09:07"));
    expect(await w.next()).toEqual(NEXT);

    const { id: eventId } = await w.row();
    vi.setSystemTime(at(4, "09:20"));
    const undone = await callRoute(eventDELETE, {
      method: "DELETE",
      route: "/api/medications/{id}/intake/{eventId}",
      params: { id: w.id, eventId },
      auth: w.auth,
    });
    expect(undone.status).toBe(200);
    expect(await w.next()).toEqual(DUE);
    await w.take(at(4, "09:30"), DUE);
    await w.correct(at(4, "09:40"), at(4, "09:03"));
    expect(await w.next()).toEqual(NEXT);
  });

  it("of a take from a batch, and leaves it to the first time after that", async () => {
    const w = await world(other);
    vi.setSystemTime(at(4, "09:05"));
    const { status } = await callRoute(bulkPOST, {
      method: "POST",
      route: "/api/medications/intake/bulk",
      auth: w.auth,
      body: {
        entries: [
          {
            medicationId: w.id,
            scheduledFor: DUE.toISOString(),
            takenAt: at(4, "09:05").toISOString(),
            idempotencyKey: "phone",
          },
        ],
      },
    });
    expect(status).toBe(200);
    await w.correct(at(4, "09:10"), at(4, "09:02"));
    expect(await w.next()).toEqual(NEXT);

    const { id: intakeId } = await w.row();
    vi.setSystemTime(at(4, "09:15"));
    const answer = await callRoute(statusPOST, {
      method: "POST",
      route: "/api/medications/intake",
      auth: w.auth,
      body: {
        intakeId,
        status: "taken",
        takenAt: at(4, "08:58").toISOString(),
      },
    });
    expect(answer.status).toBeLessThan(300);
    expect(await w.next()).toEqual(NEXT);
  });
});

it("lets the person give the take to the other dose", async () => {
  const w = await world(plan("10:00", 3));
  await w.take(at(4, "09:05"), DUE);
  const { id: eventId } = await w.row();
  vi.setSystemTime(at(4, "09:30"));
  const moved = await callRoute(eventPUT, {
    method: "PUT",
    route: "/api/medications/{id}/intake/{eventId}",
    params: { id: w.id, eventId },
    auth: w.auth,
    body: { forceSlotInstant: at(4, "10:00").toISOString() },
  });
  expect(moved.status).toBe(200);
  expect(await w.next()).toEqual(DUE);
});

describe("a dose on fixed days beside a plan counted from the last one", () => {
  const weeklyAt9 = plan("09:00", 7);
  const daily = (time: string) => plan(time, null);

  it.each([
    ["towards the weekly dose", "13:00", "13:05", "10:05"],
    ["out of its window", "08:00", "08:05", "05:05"],
    ["by minutes", "13:00", "13:05", "13:01"],
  ])("%s", async (_how, planned, taken, corrected) => {
    for (const named of [at(8, planned), undefined]) {
      await truncateAllTables(getPrismaClient());
      const w = await world(daily(planned), weeklyAt9);
      for (let day = 2; day < 8; day++) {
        await w.take(at(day, planned), at(day, planned));
      }
      await w.take(at(8, taken), named);
      await w.correct(at(8, "14:05"), at(8, corrected));
      expect((await w.row()).scheduledFor).toEqual(at(8, planned));
      // The weekly dose is still asked for.
      expect(await w.next()).toEqual(at(8, "09:00"));
    }
  });

  it.each([
    ["13:00", "13:10"],
    ["13:00", "12:50"],
    ["08:00", "08:10"],
    ["12:30", "13:00"],
  ])(
    "leaves an extra dose of %s an extra one at %s",
    async (time, corrected) => {
      const w = await world(plan("13:00", 3), plan("08:00", null));
      for (const day of [2, 3])
        await w.take(at(day, "08:00"), at(day, "08:00"));
      const due = at(4, "08:00");
      if (time !== "08:00") await w.take(due, due);
      await w.take(at(4, time), undefined, { extraDose: true });
      const open = time === "08:00" ? due : at(4, "13:00");
      expect(await w.next()).toEqual(open);
      await w.correct(at(4, "13:30"), at(4, corrected), true);
      vi.setSystemTime(at(4, time));
      expect(await w.next()).toEqual(open);
    },
  );

  it("leaves an extra dose an extra one", async () => {
    const w = await world(plan("09:00", 7), plan("13:00", 3));
    // The dose of the 4th is owed; a tablet in the night is none of it.
    await w.take(at(5, "03:17"), undefined, { extraDose: true });
    expect(await w.next()).toEqual(at(4, "13:00"));
    await w.correct(at(5, "03:30"), at(5, "03:20"), true);
    expect(await w.next()).toEqual(at(4, "13:00"));
  });

  it("goes to the dose of the day it is put on", async () => {
    const w = await world(daily("13:00"), weeklyAt9);
    await w.take(at(3, "13:00"), at(3, "13:00"));
    await w.correct(at(3, "13:10"), at(2, "13:05"), true);
    expect((await w.row()).scheduledFor).toEqual(at(2, "13:00"));
  });
});

it.each([
  ["before the dose", "20:10", "20:25"],
  ["on its minute, then later", "21:00", "21:10"],
  ["on its minute, then earlier", "21:00", "20:50"],
  ["before it, then on its minute", "20:10", "21:00"],
])(
  "keeps an extra dose %s an extra one on a single plan",
  async (_when, time, corrected) => {
    vi.setSystemTime(at(1, "00:00"));
    const user = await makeUser({ timezone: TZ });
    const auth = await makeSession(user);
    const { id } = await makeMedication(
      user,
      { startsOn: at(1, "02:00"), createdAt: at(1, "00:00") },
      [plan("21:00", null)],
    );
    const taken = at(1, time);
    vi.setSystemTime(taken);
    await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id },
      auth,
      body: { takenAt: taken.toISOString(), skipped: false, extraDose: true },
    });
    const row = () =>
      getPrismaClient().medicationIntakeEvent.findFirstOrThrow({
        where: { medicationId: id, deletedAt: null, takenAt: { not: null } },
      });
    const edit = async (body: object) => {
      const { id: eventId } = await row();
      const { status } = await callRoute(eventPUT, {
        method: "PUT",
        route: "/api/medications/{id}/intake/{eventId}",
        params: { id, eventId },
        auth,
        body,
      });
      expect(status).toBe(200);
      const [medication] = await buildMedicationsList(user.id, TZ);
      return new Date(medication!.nextDueAt as string);
    };
    vi.setSystemTime(at(1, "21:40"));
    expect(await edit({ takenAt: at(1, corrected).toISOString() })).toEqual(
      at(1, "21:00"),
    );
    // The person says it was the evening dose after all.
    expect(
      await edit({ forceSlotInstant: at(1, "21:00").toISOString() }),
    ).toEqual(at(2, "21:00"));
  },
);
