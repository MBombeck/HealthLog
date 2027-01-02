/**
 * A take that names no dose, on a medication with a plan counted from the last
 * one beside another plan (`take-among-plans.ts`). A weekly dose due yesterday
 * is still asked for, so a take tapped without its name has to answer it when
 * it is the only one owed, and never a dose that is not meant.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  daily,
  fromLast,
  naming,
  neverAskedAgain,
  run,
  start,
  type Plan,
  type Way,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

const weekly = (time: string) => fromLast(7, time);

interface Case {
  name: string;
  plans: Plan[];
  taken: string[];
  tap: string;
  /** The dose it answers, or the tap itself for an extra one. */
  answers: string;
  /** A dose still owed afterwards. */
  open?: string;
}

const CASES: Case[] = [
  {
    name: "the weekly dose just due, the daily one an hour off",
    plans: [weekly("09:00"), daily("10:00")],
    taken: ["1 09:00", ...run("10:00", 1, 7)],
    tap: "8 09:05",
    answers: "8 09:00",
    open: "8 10:00",
  },
  {
    name: "the second weekly dose, the first owed since yesterday",
    plans: [weekly("09:00"), weekly("13:00")],
    taken: ["1 09:00", "2 13:00"],
    tap: "9 13:30",
    answers: "9 13:00",
    open: "8 09:00",
  },
  {
    name: "the coming weekly dose, the first owed since the morning",
    plans: [weekly("09:00"), weekly("21:00")],
    taken: ["1 09:00", "1 21:00"],
    tap: "8 20:30",
    answers: "8 21:00",
    open: "8 09:00",
  },
  {
    name: "the weekly dose of the morning, the daily one hours ahead",
    plans: [weekly("09:00"), daily("21:00")],
    taken: ["1 09:00", ...run("21:00", 1, 7)],
    tap: "8 17:30",
    answers: "8 09:00",
    open: "8 21:00",
  },
  {
    name: "the weekly dose of yesterday, the daily one hours ahead",
    plans: [weekly("09:00"), daily("21:00")],
    taken: ["1 09:00", ...run("21:00", 1, 8)],
    tap: "9 13:00",
    answers: "8 09:00",
    open: "9 21:00",
  },
  {
    name: "the daily dose just due, the weekly one owed since yesterday",
    plans: [weekly("09:00"), daily("08:00")],
    taken: ["1 09:00", ...run("08:00", 1, 8)],
    tap: "9 09:30",
    answers: "9 08:00",
    open: "8 09:00",
  },
  {
    name: "the daily dose taken early, the weekly one owed since yesterday",
    plans: [weekly("09:00"), daily("08:00")],
    taken: ["1 09:00", ...run("08:00", 1, 8)],
    tap: "9 06:30",
    answers: "9 08:00",
    open: "8 09:00",
  },
  {
    name: "none of two owed: the daily one missed, the weekly one overdue",
    plans: [weekly("09:00"), daily("08:00")],
    taken: ["1 09:00", ...run("08:00", 1, 7)],
    tap: "8 13:00",
    answers: "8 13:00",
    open: "8 09:00",
  },
  {
    name: "not the weekly dose beside a plan taken when needed",
    plans: [weekly("09:00"), { times: ["09:00"], asNeeded: true }],
    taken: ["1 09:00"],
    tap: "9 13:00",
    answers: "9 13:00",
    open: "8 09:00",
  },
  {
    name: "as before with plans on fixed days only",
    plans: [daily("07:00"), daily("10:15")],
    taken: [...run("07:00", 1, 7), ...run("10:15", 1, 7)],
    tap: "8 09:10",
    answers: "8 10:15",
  },
];

describe("a take without a dose name", () => {
  for (const way of ["page", "batch"] satisfies Way[]) {
    it.each(CASES)(`${way}: $name`, async (c) => {
      const j = await start(c.plans, c.taken);
      expect(await j.take(way, c.tap)).toEqual({
        stored: c.answers,
        alreadyTaken: false,
      });
      if (c.answers !== c.tap) await neverAskedAgain(j, c.answers, c.tap);
      if (c.open) expect(naming(await j.asked(c.tap), c.open)).not.toEqual([]);
    });
  }
});

it("is no dose from before the medication was added", async () => {
  for (const way of ["page", "batch"] satisfies Way[]) {
    await truncateAllTables(getPrismaClient());
    const j = await start([weekly("09:00"), daily("08:00")], [], "1 10:20");
    expect((await j.asked("1 10:22")).list).toBe("1 09:00");
    expect((await j.take(way, "1 10:22")).stored).toBe("1 09:00");
  }
});

describe("an extra dose on the minute of an open weekly one", () => {
  it.each(["8 19:59", "8 20:00", "8 20:01"])(
    "stays an extra one, at %s",
    async (when) => {
      for (const other of [daily("08:00"), fromLast(3, "09:00")]) {
        await truncateAllTables(getPrismaClient());
        const taken = run("08:00", 1, 8);
        const j = await start(
          [weekly("20:00"), other],
          [
            "1 20:00",
            ...(other.every ? ["1 09:00", "4 09:00", "7 09:00"] : taken),
          ],
        );
        await j.extra(when);
        expect(naming(await j.asked("8 20:30"), "8 20:00")).toContain("list");
        // Named, a take on the minute is that dose.
        await j.take("page", "8 20:40", "8 20:00");
        await neverAskedAgain(j, "8 20:00", "8 20:40");
      }
    },
  );

  it("is that dose when the take names it on its very minute", async () => {
    const j = await start(
      [weekly("20:00"), daily("08:00")],
      ["1 20:00", ...run("08:00", 1, 8)],
    );
    await j.take("page", "8 20:00", "8 20:00");
    await neverAskedAgain(j, "8 20:00", "8 20:00");
  });
});
