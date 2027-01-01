/**
 * A dose recorded here and sent again by Apple Health is one dose. Taken late,
 * it fell into the window of another open dose, and the copy answered that one:
 * nobody was asked for the weekly injection any more.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { buildMedicationsList } from "@/lib/medications/list-read";
import { callRoute } from "../kit/call-route";
import { makeMedication, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const TZ = "Europe/Berlin";
/** A local time in July 2026. */
const at = (day: number, time: string) =>
  new Date(`2026-07-${String(day).padStart(2, "0")}T${time}:00+02:00`);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

const daily = (...times: string[]) => ({
  windowStart: times[0]!,
  windowEnd: times.at(-1)!,
  timesOfDay: times,
});
const asNeeded = {
  ...daily("00:00"),
  timesOfDay: [],
  scheduleType: "PRN" as const,
};
const weekly = (time: string) => ({ ...daily(time), rollingIntervalDays: 7 });
type Plan = ReturnType<typeof daily> & {
  rollingIntervalDays?: number;
  scheduleType?: "PRN";
};

/** Every dose up to the 7th is taken; the 8th is the day of the weekly one. */
async function world(plans: Plan[]) {
  vi.setSystemTime(at(1, "00:00"));
  const user = await makeUser({ timezone: TZ });
  const auth = await makeSession(user);
  const { id } = await makeMedication(
    user,
    {
      startsOn: at(1, "02:00"),
      createdAt: at(1, "00:00"),
      externalSource: "APPLE_HEALTH",
      externalId: "health-medication",
    },
    plans,
  );
  const take = async (now: Date, body: object) => {
    vi.setSystemTime(now);
    const { status } = await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id },
      auth,
      body: { takenAt: now.toISOString(), skipped: false, ...body },
    });
    expect(status).toBe(201);
  };
  for (const { timesOfDay, rollingIntervalDays } of plans) {
    for (let day = 1; day < 8; day += rollingIntervalDays ?? 1) {
      for (const time of timesOfDay) {
        await take(at(day, time), { scheduledFor: at(day, time) });
      }
    }
  }
  return {
    take,
    /** Apple Health sends a dose without a scheduled time of its own. */
    health: async (externalId: string, taken: Date) => {
      vi.setSystemTime(at(8, "11:27"));
      const takenAt = taken.toISOString();
      const { status } = await callRoute(bulkPOST, {
        method: "POST",
        route: "/api/medications/intake/bulk",
        auth,
        body: {
          entries: [
            {
              medicationId: id,
              skipped: false,
              source: "APPLE_HEALTH",
              externalId,
              takenAt,
              scheduledFor: takenAt,
            },
          ],
        },
      });
      expect(status).toBeLessThan(300);
    },
    /** The takes of the 8th: the time of the dose, and the Health record. */
    takes: async () => {
      const rows = await getPrismaClient().medicationIntakeEvent.findMany({
        where: {
          medicationId: id,
          deletedAt: null,
          takenAt: { gte: at(8, "00:00") },
        },
        orderBy: [{ takenAt: "asc" }, { id: "asc" }],
      });
      return rows.map(({ scheduledFor, externalId }) => [
        scheduledFor.toLocaleTimeString("en-GB", {
          timeZone: TZ,
          timeStyle: "short",
        }),
        externalId,
      ]);
    },
    next: async () => {
      vi.setSystemTime(at(8, "11:30"));
      const [medication] = await buildMedicationsList(user.id, TZ);
      return new Date(medication!.nextDueAt as string);
    },
  };
}

describe("a copy from Apple Health", () => {
  it.each([
    [
      "a daily tablet, the weekly dose open",
      daily("08:00", "14:00"),
      weekly("09:00"),
    ],
    ["the weekly dose, the daily one open", weekly("08:00"), daily("09:00")],
    ["one weekly dose, the other open", weekly("08:00"), weekly("09:00")],
    ["one daily tablet, the other open", daily("08:00"), daily("09:00")],
  ])("joins %s", async (_name, taken, open) => {
    for (const copied of ["09:12", "09:14", "09:16"]) {
      await truncateAllTables(getPrismaClient());
      const w = await world([taken, open]);
      await w.take(at(8, "09:12"), { scheduledFor: at(8, "08:00") });
      await w.health("one", at(8, copied));
      expect(await w.takes()).toEqual([["08:00", "one"]]);
      expect(await w.next()).toEqual(at(8, "09:00"));
      // The same record again, then another one of the same minutes.
      await w.health("one", at(8, copied));
      expect(await w.takes()).toEqual([["08:00", "one"]]);
      await w.health("two", at(8, "09:13"));
      expect(await w.takes()).toHaveLength(2);
      expect(await w.next()).toEqual(at(8, "09:00"));
    }
  });

  it("joins an extra dose on the minute of an open one", async () => {
    for (const open of [daily("09:00"), weekly("09:00")]) {
      await truncateAllTables(getPrismaClient());
      const w = await world([open, daily("08:00")]);
      await w.take(at(8, "08:00"), { scheduledFor: at(8, "08:00") });
      await w.take(at(8, "09:00"), { extraDose: true });
      await w.health("one", at(8, "09:00"));
      expect(await w.takes()).toEqual([
        ["08:00", null],
        ["09:00", "one"],
      ]);
      expect(await w.next()).toEqual(at(8, "09:00"));
    }
  });

  it("joins an extra dose and answers nothing", async () => {
    const w = await world([daily("08:00"), weekly("09:00")]);
    await w.take(at(8, "08:00"), { scheduledFor: at(8, "08:00") });
    await w.take(at(8, "09:12"), { extraDose: true });
    await w.health("one", at(8, "09:14"));
    expect(await w.takes()).toEqual([
      ["08:00", null],
      ["09:12", "one"],
    ]);
    expect(await w.next()).toEqual(at(8, "09:00"));
  });

  it("is the open dose when nothing was recorded here at that time", async () => {
    const w = await world([daily("08:00"), weekly("09:00")]);
    await w.take(at(8, "08:02"), { scheduledFor: at(8, "08:00") });
    // Logged in Apple Health alone, an hour after the tablet.
    await w.health("weekly", at(8, "09:10"));
    expect(await w.next()).toEqual(at(9, "08:00"));
  });

  it.each([
    ["a tablet and a weekly dose", [daily("08:00"), weekly("09:00")]],
    ["a dose taken when needed", [asNeeded]],
    ["one beside a tablet", [daily("08:00"), asNeeded]],
  ])(
    "keeps two doses minutes apart, both from there: %s",
    async (_n, plans) => {
      const w = await world(plans);
      await w.health("one", at(8, "08:03"));
      await w.health("two", at(8, "08:05"));
      expect((await w.takes()).map(([, id]) => id)).toEqual(["one", "two"]);
    },
  );
});
