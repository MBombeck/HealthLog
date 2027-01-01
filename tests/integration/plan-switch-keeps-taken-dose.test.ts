/**
 * One plan that goes over from fixed days to counting from the last dose, or
 * back, while a dose is open. The dose taken afterwards stood on its slot, and
 * the list and the card went on asking for it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { GET as complianceGET } from "@/app/api/medications/[id]/compliance/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { PUT as medicationPUT } from "@/app/api/medications/[id]/route";
import { GET as listGET } from "@/app/api/medications/route";
import { callRoute } from "../kit/call-route";
import { makeMedication, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const TZ = "Europe/Berlin";
/** "16 21:00" is 21:00 in Berlin on 16 July 2026, a Thursday. */
const at = (clock: string) => {
  const [day, time] = clock.split(" ");
  return new Date(`2026-07-${day}T${time}:00+02:00`);
};
const clockOf = (instant: string | null) =>
  instant &&
  new Date(instant).toLocaleString("sv-SE", { timeZone: TZ }).slice(8, 16);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

const plan = (time: string, over: object = {}) => ({
  windowStart: time,
  windowEnd: time,
  timesOfDay: [time],
  ...over,
});
const thursdays = plan("21:00", { rrule: "FREQ=WEEKLY;BYDAY=MO,TH" });
const daily = plan("21:00", { rrule: "FREQ=DAILY" });
const every = (rollingIntervalDays: number, time: string) => ({
  ...plan(time),
  rollingIntervalDays,
});

async function world(first: ReturnType<typeof plan>, taken: string[]) {
  vi.setSystemTime(at("13 06:00"));
  const user = await makeUser({ timezone: TZ });
  const auth = await makeSession(user);
  const { id } = await makeMedication(
    user,
    { startsOn: new Date("2026-07-13"), createdAt: at("13 06:00") },
    [first],
  );
  const get = { method: "GET" as const, auth };
  const w = {
    take: async (now: string, slot: string) => {
      vi.setSystemTime(at(now));
      const { status } = await callRoute(intakePOST, {
        method: "POST",
        route: "/api/medications/{id}/intake",
        params: { id },
        auth,
        body: {
          takenAt: at(now).toISOString(),
          skipped: false,
          scheduledFor: at(slot).toISOString(),
        },
      });
      expect(status).toBe(201);
    },
    change: async (now: string, next: ReturnType<typeof plan>) => {
      vi.setSystemTime(at(now));
      const { status } = await callRoute(medicationPUT, {
        method: "PUT",
        route: "/api/medications/{id}",
        params: { id },
        auth,
        body: { schedules: [next] },
      });
      expect(status).toBe(200);
    },
    /** What the list asks for next, and what state the card shows. */
    asks: async (now: string) => {
      vi.setSystemTime(at(now));
      const list = await callRoute(listGET, {
        ...get,
        route: "/api/medications",
      });
      const card = await callRoute(complianceGET, {
        ...get,
        route: "/api/medications/{id}/compliance",
        params: { id },
      });
      const { currentDose } = (
        card.data as {
          complianceDisplay: {
            currentDose: { targetAt: string; state: string };
          };
        }
      ).complianceDisplay;
      const [medication] = list.data as { nextDueAt: string | null }[];
      return {
        list: clockOf(medication!.nextDueAt),
        card: `${clockOf(currentDose.targetAt)} ${currentDose.state}`,
      };
    },
  };
  for (const clock of taken) await w.take(clock, clock);
  return w;
}

describe("the open dose after a change to counting from the last one", () => {
  it.each([
    [
      "within the half hour",
      "16 21:30",
      "16 21:40",
      every(7, "12:30"),
      "23 12:30",
    ],
    ["the next morning", "17 08:00", "17 08:05", every(7, "12:30"), "24 12:30"],
    ["the next evening", "17 19:18", "17 19:20", every(7, "21:00"), "24 21:00"],
    [
      "every day from then",
      "16 21:30",
      "16 21:40",
      every(1, "12:30"),
      "17 12:30",
    ],
    ["every two days", "17 08:00", "17 08:05", every(2, "12:30"), "19 12:30"],
  ])("is answered %s", async (_when, changed, taken, next, due) => {
    for (const [first, before] of [
      [thursdays, []],
      [thursdays, ["13 21:00"]],
      [daily, ["14 21:00", "15 21:00"]],
    ] as const) {
      await truncateAllTables(getPrismaClient());
      const w = await world(first, [...before]);
      await w.change(changed, next);
      await w.take(taken, "16 21:00");
      const asked = await w.asks(taken);
      expect(asked.list).toBe(due);
      expect(asked.card).not.toMatch(/due|overdue|missed/);
    }
  });

  it("is answered after two changes on one day", async () => {
    const w = await world(daily, ["14 21:00", "15 21:00"]);
    await w.change("16 21:10", every(7, "12:30"));
    await w.change("16 21:20", every(7, "09:00"));
    await w.take("16 21:30", "16 21:00");
    expect((await w.asks("16 21:31")).list).toBe("23 09:00");
  });

  it("is answered after the change was taken back", async () => {
    const w = await world(daily, ["14 21:00", "15 21:00"]);
    await w.change("16 21:10", every(7, "12:30"));
    await w.change("16 21:20", daily);
    await w.take("16 21:30", "16 21:00");
    expect((await w.asks("16 21:31")).list).toBe("17 21:00");
  });
});

it.each([
  // Never taken, or taken so long ago that the next one lies before the change.
  ["before its time of day", [], "15 08:00", every(7, "12:30"), "15 12:30"],
  ["after its time of day", [], "15 19:00", every(7, "12:30"), "16 12:30"],
  [
    "a long time after",
    ["13 21:00"],
    "20 08:00",
    every(2, "12:30"),
    "20 12:30",
  ],
])(
  "asks for no dose from before the change, %s",
  async (_when, taken, changed, next, due) => {
    const w = await world(daily, [...taken]);
    await w.change(changed, next);
    const now = `${due.split(" ")[0]} 13:00`;
    expect((await w.asks(changed)).list).toBe(due);
    // Once, until it is taken; the next one counts from there.
    expect((await w.asks(now)).list).toBe(due);
    await w.take(now, due);
    const days = Number(due.split(" ")[0]) + next.rollingIntervalDays;
    expect((await w.asks(now)).list).toBe(`${days} 12:30`);
  },
);

it("counts from the last dose when none was open at the change", async () => {
  const w = await world(daily, ["14 21:00", "15 21:00", "16 21:00"]);
  await w.change("16 21:30", every(7, "12:30"));
  expect((await w.asks("16 21:31")).list).toBe("23 12:30");
});

it("leaves the dose taken before a change to fixed days answered", async () => {
  const w = await world(every(7, "21:00"), ["13 21:00"]);
  await w.take("20 21:05", "20 21:00");
  await w.change("20 21:30", daily);
  expect((await w.asks("20 21:31")).list).toBe("21 21:00");
});
