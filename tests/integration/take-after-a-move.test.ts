/**
 * A dose taken before a move to another time zone is not stored a second time.
 * The list can ask for the 08:00 of that day again on the new clock; a tap on
 * it answers with the recorded take, on every way a dose is recorded. A dose
 * that is still open is stored, and so is one meant as an extra.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchNotification: vi.fn(async () => ({
    dispatched: true,
    channelsAttempted: 1,
    channelsSucceeded: 1,
  })),
}));

import { PUT as zonePUT } from "@/app/api/auth/me/timezone/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import { zonedWallClockToUtc } from "@/lib/tz/wall-clock";
import { callRoute } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

/** A local time on 8 July 2026. */
const at = (time: string, zone: string, day = 8) => {
  const [hour, minute] = time.split(":").map(Number);
  return zonedWallClockToUtc(
    { year: 2026, month: 7, day, hour: hour!, minute: minute! },
    zone,
  );
};
const HOME = "Europe/Berlin";

/** The local times reminded of by the checks of that day, every half hour. */
async function reminded(zone: string, from: string, day = 8) {
  vi.mocked(dispatchNotification).mockClear();
  const end = +at("23:45", zone, day);
  for (let t = +at(from, zone, day); t < end; t += 30 * 60_000) {
    vi.setSystemTime(t);
    await handleReminderCheck([]);
  }
  const slots = vi
    .mocked(dispatchNotification)
    .mock.calls.map(([{ metadata }]) =>
      new Date(metadata!.scheduledAt as string).toLocaleTimeString("en-GB", {
        timeZone: zone,
        hour: "2-digit",
        minute: "2-digit",
      }),
    );
  return [...new Set(slots)].sort();
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

const daily = (...timesOfDay: string[]) => ({
  windowStart: timesOfDay[0]!,
  windowEnd: timesOfDay[0]!,
  timesOfDay,
});
const weekly = { ...daily("09:00"), rollingIntervalDays: 7 };

async function world(schedules: object[], home = HOME) {
  const prisma = getPrismaClient();
  vi.setSystemTime(at("00:00", home));
  const user = await makeUser({ timezone: home });
  const auth = await makeSession(user);
  const { id } = await prisma.medication.create({
    data: {
      userId: user.id,
      name: "Tablet",
      dose: "1",
      startsOn: new Date("2026-07-08T00:00:00Z"),
      schedules: { create: schedules as never },
    },
  });
  const page = async (now: Date, body: object) => {
    vi.setSystemTime(now);
    const res = await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id },
      auth,
      body: { takenAt: now.toISOString(), skipped: false, ...body },
    });
    return res;
  };
  return {
    page,
    batch: async (now: Date, body: object) => {
      vi.setSystemTime(now);
      const { data } = await callRoute(bulkPOST, {
        method: "POST",
        route: "/api/medications/intake/bulk",
        auth,
        body: {
          entries: [
            {
              medicationId: id,
              takenAt: now.toISOString(),
              idempotencyKey: crypto.randomUUID(),
              ...body,
            },
          ],
        },
      });
      return (data as { entries: { status: string; takenAt?: string }[] })
        .entries[0]!;
    },
    move: async (now: Date, timezone: string) => {
      vi.setSystemTime(now);
      const res = await callRoute(zonePUT, {
        method: "PUT",
        route: "/api/auth/me/timezone",
        auth,
        body: { timezone },
      });
      expect(res.status).toBe(200);
    },
    takes: () =>
      prisma.medicationIntakeEvent.count({
        where: { medicationId: id, deletedAt: null, takenAt: { not: null } },
      }),
  };
}

const MOVES = [
  ["Europe/Athens", "12:00"],
  ["Europe/London", "11:00"],
  ["America/New_York", "08:10"],
] as const;

describe.each(MOVES)("a dose taken before a move to %s", (zone, later) => {
  const plans: [string, object[], string][] = [
    ["alone", [daily("08:00")], "08:00"],
    // Six hours on, 08:00 is as near to the evening dose: it is open.
    ...(zone === "America/New_York"
      ? []
      : [
          ["twice a day", [daily("08:00", "20:00")], "08:00"] as [
            string,
            object[],
            string,
          ],
        ]),
    ["beside a weekly one", [daily("08:00"), weekly], "08:00"],
    ["a weekly one, by an old screen", [daily("08:00"), weekly], "09:00"],
  ];
  it.each(plans)("is not stored twice (%s)", async (_, schedules, time) => {
    const w = await world(schedules);
    const taken = at("08:03", HOME);
    await w.page(taken, { scheduledFor: at("08:00", HOME).toISOString() });
    if (schedules.includes(weekly)) {
      await w.page(at("09:04", HOME), {
        scheduledFor: at("09:00", HOME).toISOString(),
      });
    }
    const stored = await w.takes();
    await w.move(at("09:30", HOME), zone);
    // The weekly dose is no slot of that day any more: only a screen from
    // before the move still names it.
    const slot = at(time, time === "08:00" ? zone : HOME).toISOString();
    const now = at(later, zone);
    // That instant is the tablet's 08:00 in London.
    const isTablet = time === "08:00" || zone === "Europe/London";
    const first = isTablet ? taken : at("09:04", HOME);

    const { status, data } = await w.page(now, { scheduledFor: slot });
    expect(status).toBeLessThan(300);
    expect(data).toMatchObject({
      alreadyTaken: true,
      takenAt: first.toISOString(),
    });
    expect(await w.batch(now, { scheduledFor: slot })).toMatchObject({
      status: "alreadyTaken",
      takenAt: first.toISOString(),
    });
    expect(await w.takes()).toBe(stored);

    // Meant as one more, it is stored.
    await w.page(now, { extraDose: true });
    expect(await w.takes()).toBe(stored + 1);
  });

  it("leaves the open ones to be stored", async () => {
    const w = await world([daily("08:00", "20:00")]);
    await w.page(at("08:03", HOME), {
      scheduledFor: at("08:00", HOME).toISOString(),
    });
    await w.move(at("09:30", HOME), zone);
    const evening = at("20:05", zone);
    const { data } = await w.page(evening, {
      scheduledFor: at("20:00", zone).toISOString(),
    });
    expect(data).not.toMatchObject({ alreadyTaken: true });
    const morning = at("08:05", zone, 9);
    await w.page(morning, { scheduledFor: at("08:00", zone, 9).toISOString() });
    expect(await w.takes()).toBe(3);
  });
});

describe.each(MOVES)("reminders after a move to %s", (zone) => {
  it("skip the dose taken before it, not the open ones", async () => {
    const w = await world([daily("08:00", "20:00")]);
    await w.page(at("08:03", HOME), {
      scheduledFor: at("08:00", HOME).toISOString(),
    });
    await w.move(at("09:30", HOME), zone);
    expect(await reminded(zone, "07:30")).toEqual(
      zone === "America/New_York" ? ["08:00", "20:00"] : ["20:00"],
    );
    expect(await reminded(zone, "07:30", 9)).toEqual(["08:00", "20:00"]);
  });

  it("skip both doses of two plans", async () => {
    const w = await world([daily("08:00"), weekly]);
    for (const time of ["08:00", "09:00"]) {
      await w.page(at(time, HOME), {
        scheduledFor: at(time, HOME).toISOString(),
      });
    }
    await w.move(at("09:30", HOME), zone);
    expect(await reminded(zone, "07:30")).toEqual([]);
    expect(await reminded(zone, "07:30", 9)).toEqual(["08:00"]);
  });

  it("go out for a dose nobody took", async () => {
    const w = await world([daily("08:00")]);
    await w.move(at("07:00", HOME), zone);
    expect(await reminded(zone, "07:30")).toEqual(["08:00"]);
  });
});

it("stores a dose nobody took before the move", async () => {
  const w = await world([daily("08:00")]);
  await w.move(at("09:30", HOME), "Europe/Athens");
  const now = at("12:00", "Europe/Athens");
  await w.page(now, {
    scheduledFor: at("08:00", "Europe/Athens").toISOString(),
  });
  expect(await w.takes()).toBe(1);
});

describe.each([
  ["Pacific/Auckland", "Pacific/Honolulu"],
  ["Asia/Tokyo", "America/Los_Angeles"],
])("a move from %s to %s, where the day comes twice", (home, zone) => {
  const taken = async (schedule: object) => {
    const w = await world([schedule], home);
    await w.page(at("08:03", home), {
      scheduledFor: at("08:00", home).toISOString(),
    });
    await w.move(at("09:30", home), zone);
    return w;
  };
  const again = { scheduledFor: at("08:00", zone).toISOString() };

  it("asks for the next tablet and stores it", async () => {
    const w = await taken(daily("08:00"));
    expect(await reminded(zone, "07:30")).toEqual(["08:00"]);
    await w.page(at("08:05", zone), again);
    expect(await w.takes()).toBe(2);
  });

  it("keeps a dose of one weekday done", async () => {
    const w = await taken({ ...daily("08:00"), daysOfWeek: "3" });
    expect(await reminded(zone, "07:30")).toEqual([]);
    const { data } = await w.page(at("08:05", zone), again);
    expect(data).toMatchObject({ alreadyTaken: true });
    expect(await w.takes()).toBe(1);
  });
});

it("sends no reminder for a dose skipped before the move, and stores its take", async () => {
  const w = await world([daily("08:00")]);
  const scheduledFor = at("08:00", HOME).toISOString();
  await w.page(at("08:03", HOME), {
    scheduledFor,
    takenAt: undefined,
    skipped: true,
  });
  await w.move(at("09:30", HOME), "Europe/Athens");
  expect(await reminded("Europe/Athens", "07:30")).toEqual([]);
  await w.page(at("12:00", "Europe/Athens"), {
    scheduledFor: at("08:00", "Europe/Athens").toISOString(),
  });
  expect(await w.takes()).toBe(1);
});

it.each([
  [["08:00", "20:00"], "08:00", "America/Los_Angeles"],
  // Exactly halfway between two doses.
  [["08:00", "20:00"], "08:00", "America/New_York"],
  [["08:00"], "08:00", "Pacific/Honolulu"],
  [["06:00", "12:00", "18:00", "23:30"], "12:00", "America/New_York"],
])(
  "stores the next of %j, its %s after a move to %s",
  async (times, time, zone) => {
    const w = await world([daily(...times)]);
    await w.page(at(time, HOME), {
      scheduledFor: at(time, HOME).toISOString(),
    });
    await w.move(at("12:30", HOME), zone);
    expect(await reminded(zone, "05:00")).toContain(time);
    await w.page(at(time, zone), {
      scheduledFor: at(time, zone).toISOString(),
    });
    expect(await w.takes()).toBe(2);
  },
);
