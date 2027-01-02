/**
 * A second take of a dose already recorded, naming no dose. Within two hours it
 * is the same one reported again; later it is a second one and is stored as an
 * extra dose. It was answered "already taken" and was on record nowhere.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import {
  clockOf,
  daily,
  fromLast,
  later,
  onDays,
  run,
  start,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

const WAYS = ["page", "batch"] as const;
const PLANS = [
  {
    name: "a daily tablet",
    plan: daily("08:00"),
    before: run("08:00", 1, 7),
    taken: "8 08:00",
    again: "8 11:00",
    next: "9 08:00",
  },
  {
    name: "a weekly injection",
    plan: onDays("MO", "09:00"),
    before: [],
    taken: "6 09:00",
    again: "9 09:00",
    next: "13 09:00",
  },
  {
    name: "one counted from the last",
    plan: fromLast(7, "09:00"),
    before: ["1 09:00"],
    taken: "8 09:00",
    again: "11 09:00",
    // A dose too many moves the plan on as well.
    next: "18 09:00",
  },
];

it.each(WAYS.flatMap((way) => PLANS.map((p) => ({ ...p, way }))))(
  "$name is stored twice, $way",
  async ({ way, plan, before, taken, again, next }) => {
    const j = await start([plan], before);
    await j.take(way, taken);
    expect(await j.take(way, again)).toEqual({
      stored: again,
      alreadyTaken: false,
    });
    const asked = await j.asked(again);
    expect([asked.list, asked.dashboard]).toEqual([next, next]);
  },
);

it.each(["page"] as const)("is one within two hours, %s", async (way) => {
  const j = await start([daily("08:00")], run("08:00", 1, 7));
  await j.take(way, "8 08:00");
  expect(await j.take(way, "8 09:30")).toEqual({
    stored: null,
    alreadyTaken: true,
  });
  // The way out the answer offers.
  expect(await j.extra("8 09:31")).toMatchObject({ stored: "8 09:31" });
});

it.each(
  WAYS.flatMap((way) =>
    PLANS.flatMap((p) =>
      [1, 8, 30, 90].map((minutes) => ({ ...p, way, minutes })),
    ),
  ),
)(
  "$name named and tapped again after $minutes minutes is one, $way",
  async ({ way, plan, before, taken, minutes }) => {
    const j = await start([plan], before);
    await j.take(way, clockOf(later(taken, 2)), taken);
    const again = clockOf(later(taken, 2 + minutes));
    expect(await j.take(way, again)).toEqual({
      stored: null,
      alreadyTaken: true,
    });
  },
);

it.each(
  WAYS.flatMap((way) =>
    [1, 30, 119].flatMap((minutes) =>
      [0, 1, 2, 3, 4, 5, 8].flatMap((late) =>
        [true, false].map((named) => ({ way, minutes, late, named })),
      ),
    ),
  ),
)(
  "is one $minutes minutes after a dose $late days late, named $named, $way",
  async ({ way, minutes, late, named }) => {
    const j = await start([fromLast(3, "09:00")], ["1 09:00"]);
    await j.take(way, `${4 + late} 10:00`, named ? "4 09:00" : undefined);
    const again = `${4 + late} ${10 + Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
    expect(await j.take(way, again)).toEqual({
      stored: null,
      alreadyTaken: true,
    });
    expect((await j.asked(again)).list).toBe(`${String(7 + late)} 09:00`);
  },
);

it.each(WAYS)(
  "is one after midnight, and the morning dose stays open, %s",
  async (way) => {
    const j = await start(
      [daily("06:00", "20:00")],
      [...run("06:00", 1, 8), ...run("20:00", 1, 7)],
    );
    await j.take(way, "9 00:30", "8 20:00");
    expect(await j.take(way, "9 00:50")).toEqual({
      stored: null,
      alreadyTaken: true,
    });
    expect((await j.asked("9 06:05")).list).toBe("9 06:00");
  },
);

it.each(WAYS.flatMap((way) => [1, 8, 90].map((minutes) => ({ way, minutes }))))(
  "is one $minutes minutes after the weekly dose, the daily one missed, $way",
  async ({ way, minutes }) => {
    const j = await start(
      [daily("08:00"), fromLast(7, "09:00")],
      [...run("08:00", 1, 7), "1 09:00"],
    );
    await j.take(way, "8 13:55", "8 09:00");
    const again = clockOf(later("8 13:55", minutes));
    expect(await j.take(way, again)).toEqual({
      stored: null,
      alreadyTaken: true,
    });
  },
);
