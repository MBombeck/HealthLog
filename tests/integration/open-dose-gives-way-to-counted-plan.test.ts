/**
 * A dose of fixed days is open when its plan is changed to count from the last
 * one, with its first time still to come: 08:00, changed at 11:40 to 18:00.
 * The old one is asked for until then. From 18:00 on there is one dose, the
 * new one, and whichever of the two is taken or skipped, none is left. Both
 * stayed open and both were reminded until midnight, and for days on a weekly
 * plan.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import {
  clockOf,
  daily,
  fromLast,
  onDays,
  run,
  start,
  type Journey,
  type Plan,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

const OLD = "8 08:00";
/** 8 July 2026 is a Wednesday. */
const PLANS: Array<[string, Plan[], string[], number, string]> = [
  [
    "Wednesdays to every day",
    [onDays("WE", "08:00")],
    ["1 08:00"],
    1,
    "8 18:00",
  ],
  [
    "Wednesdays to every 3 days",
    [onDays("WE", "08:00")],
    ["1 08:00"],
    3,
    "8 18:00",
  ],
  [
    "Wednesdays to every 7 days",
    [onDays("WE", "08:00")],
    ["1 08:00"],
    7,
    "8 18:00",
  ],
  [
    "Wednesdays, never taken, to every 3 days",
    [onDays("WE", "08:00")],
    [],
    3,
    "8 18:00",
  ],
  [
    "Wednesdays to every 3 days from the next morning",
    [onDays("WE", "08:00")],
    ["1 08:00"],
    3,
    "9 07:00",
  ],
  ["daily to every day", [daily("08:00")], run("08:00", 1, 7), 1, "8 18:00"],
  [
    "Wednesdays beside a daily one",
    [onDays("WE", "08:00"), daily("21:00")],
    ["1 08:00", ...run("21:00", 1, 7)],
    3,
    "8 18:00",
  ],
];

/** Of the two doses, those each surface asks for at `when`. */
async function askedFor(j: Journey, when: string, next: string) {
  const { today, slots, lockScreen, reminders } = await j.asked(when);
  return Object.fromEntries(
    Object.entries({ today, slots, lockScreen, reminders }).map(
      ([surface, doses]) => [
        surface,
        doses.filter((dose) => dose === OLD || dose === next),
      ],
    ),
  );
}

/** Of the two doses, those the history calls missed. */
const missedOf = (rows: Awaited<ReturnType<Journey["history"]>>["rows"]) =>
  rows.filter((row) => row.state === "missed" && clockOf(row.at) === OLD);

describe.each(PLANS)("%s", (_name, plans, taken, every, next) => {
  const time = next.slice(2);
  const day = next.slice(0, 1);
  const hour = Number(time.slice(0, 2));
  const clock = (h: number, m: number) =>
    `${day} ${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  const changed = async () => {
    const j = await start(plans, taken);
    await j.asked("8 07:30");
    await j.change("8 11:40", [fromLast(every, time), ...plans.slice(1)]);
    return j;
  };

  it("is asked for at the old time until the new one comes, then at that", async () => {
    const j = await changed();
    const before = await askedFor(j, "8 11:41", next);
    expect(before.reminders).toEqual([OLD]);
    for (const when of [clock(hour, 1), clock(hour + 3, 0)]) {
      const asked = await askedFor(j, when, next);
      // The slots of the calendar list an open dose counted from the last one
      // only once it is half a rhythm late: the apps read it as the next dose.
      asked.slots = asked.slots!.filter((dose) => dose !== next);
      expect({ when, ...asked }).toEqual({
        when,
        today: [next],
        slots: [],
        lockScreen: [next],
        reminders: [next],
      });
      const { list, card } = await j.asked(when);
      expect([list, card]).toEqual([next, next]);
    }
    const { rows } = await j.history(clock(hour, 30));
    expect(missedOf(rows)).toEqual([]);
  });

  it.each([
    ["the old one before", hour - 2, OLD],
    ["the new one before", hour - 2, next],
    ["the old one after", hour + 1, OLD],
    ["the new one after", hour + 1, next],
    ["one without a name", hour + 1, undefined],
  ])("leaves none once it is taken: %s", async (_case, at, named) => {
    for (const way of ["page", "batch"] as const) {
      await truncateAllTables(getPrismaClient());
      const j = await changed();
      await j.asked(clock(at, 0));
      const { alreadyTaken, stored } = await j.take(way, clock(at, 5), named);
      expect({ alreadyTaken, isStored: stored !== null }).toEqual({
        alreadyTaken: false,
        isStored: true,
      });
      for (const when of [
        clock(at, 6),
        clock(hour + 2, 0),
        clock(hour + 4, 0),
      ]) {
        const asked = await askedFor(j, when, next);
        expect({ way, when, ...asked }).toEqual({
          way,
          when,
          today: [],
          slots: [],
          lockScreen: [],
          reminders: [],
        });
      }
      const { rows } = await j.history(clock(hour + 2, 0));
      expect(missedOf(rows)).toEqual([]);
    }
  });

  it("leaves none once the new one is skipped", async () => {
    const j = await changed();
    await j.asked(clock(hour, 1));
    await j.skip(clock(hour, 5), next);
    for (const when of [clock(hour, 6), clock(hour + 3, 0)]) {
      const asked = await askedFor(j, when, next);
      expect({ when, ...asked }).toEqual({
        when,
        today: [],
        slots: [],
        lockScreen: [],
        reminders: [],
      });
    }
  });
});
