/**
 * A take that names no dose, hours after one was skipped. With another dose
 * open or about to be due it is that one, and the skip stays: filed on the
 * skipped dose, the open one was asked for and would have been taken twice.
 * With no other, it is the skipped one, taken after all.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { daily, fromLast, onDays, start, type Plan } from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});

const week = (time: string) =>
  [1, 2, 3, 4, 5, 6, 7].map((day) => `${day} ${time}`);

describe.each(["page", "batch"] as const)("without a name, %s", (way) => {
  it.each<[string, Plan[], string[], string]>([
    [
      "one plan of two times",
      [daily("20:00", "23:00")],
      [...week("20:00"), ...week("23:00")],
      "8 21:05",
    ],
    [
      "two daily plans",
      [daily("20:00"), daily("23:00")],
      [...week("20:00"), ...week("23:00")],
      "8 21:30",
    ],
    [
      "a weekly and a daily plan",
      [onDays("WE", "20:00"), daily("23:00")],
      ["1 20:00", ...week("23:00")],
      "8 21:30",
    ],
    [
      "a daily plan and one counted from the last dose",
      [daily("20:00"), fromLast(7, "23:00")],
      [...week("20:00"), "1 23:00"],
      "8 22:10",
    ],
  ])("%s: the dose about to be due", async (_, plans, taken, when) => {
    const j = await start(plans, taken);
    await j.skip("8 20:05", "8 20:00");
    expect((await j.take(way, when)).stored).toBe("8 23:00");
  });

  it("the one of the evening, hours after both", async () => {
    const j = await start(
      [onDays("WE", "20:00"), daily("23:00")],
      ["1 20:00", ...week("23:00")],
    );
    await j.skip("8 20:05", "8 20:00");
    expect((await j.take(way, "9 01:30")).stored).toBe("8 23:00");
  });

  it("none, with the one of the evening over as well", async () => {
    const j = await start(
      [onDays("WE", "20:00"), daily("23:00")],
      ["1 20:00", ...week("23:00")],
    );
    await j.skip("8 20:05", "8 20:00");
    expect((await j.take(way, "9 03:30")).stored).toBe("9 03:30");
  });

  it("none, more than six hours after the skipped one", async () => {
    const j = await start([onDays("WE", "08:00")], ["1 08:00"]);
    await j.skip("8 08:05", "8 08:00");
    expect((await j.take(way, "8 14:30")).stored).toBe("8 14:30");
  });

  it("the dose open for days", async () => {
    const j = await start(
      [daily("20:00"), fromLast(5, "12:00")],
      [...week("20:00"), "1 12:00"],
    );
    await j.skip("8 20:05", "8 20:00");
    await j.take(way, "8 20:40");
    const { list, today } = await j.asked("8 20:50");
    expect(list).toBe("9 20:00");
    expect(today).toEqual([]);
  });

  it("the skipped one, with no other open", async () => {
    const j = await start([daily("20:00")], week("20:00"));
    await j.skip("8 20:05", "8 20:00");
    expect((await j.take(way, "8 21:05")).stored).toBe("8 20:00");
  });
});
