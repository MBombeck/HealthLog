/**
 * Two plans of one medication on the same minute are one dose. One row stands
 * for it, and it answered one plan's slot: the other plan's stayed open, was
 * asked for again and ended as missed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  daily,
  naming,
  neverAskedAgain,
  onDays,
  run,
  start,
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

const WAYS: Way[] = ["page", "batch"];

describe("two plans on the same minute are one dose", () => {
  const twins = [daily("10:15"), daily("10:15")];

  it.each(WAYS)("taken early, %s", async (way) => {
    const j = await start(twins, run("10:15", 1, 2));
    expect((await j.take(way, "3 09:10", "3 10:15")).stored).toBe("3 10:15");
    await neverAskedAgain(j, "3 10:15", "3 09:10");
  });

  it.each(WAYS)("taken after midnight, %s", async (way) => {
    const j = await start([daily("21:00"), daily("21:00")], []);
    expect((await j.take(way, "2 00:20", "1 21:00")).stored).toBe("1 21:00");
    await neverAskedAgain(j, "1 21:00", "2 00:20");
  });

  it("daily and on Wednesdays", async () => {
    const j = await start([daily("10:15"), onDays("WE", "10:15")], []);
    await j.take("page", "1 10:30", "1 10:15");
    await neverAskedAgain(j, "1 10:15", "1 10:30");
    expect(naming(await j.asked("2 10:20"), "2 10:15")).toContain("reminders");
  });

  it.each(["take", "skip"] as const)(
    "daily and on Wednesdays, overdue, answered by name: %s",
    async (answer) => {
      const j = await start([daily("08:00"), onDays("WE", "08:00")], []);
      await j.asked("8 07:30");
      const when = answer === "take" ? "8 11:40" : "8 09:17";
      if (answer === "take") await j.take("page", when, "8 08:00");
      else await j.skip(when, "8 08:00");
      await neverAskedAgain(j, "8 08:00", when);
    },
  );

  it("taken again: already on record", async () => {
    const j = await start(twins, []);
    await j.take("page", "1 10:16", "1 10:15");
    expect(await j.take("page", "1 10:40", "1 10:15")).toEqual({
      stored: null,
      alreadyTaken: true,
    });
  });

  it("skipped", async () => {
    const j = await start(twins, []);
    await j.skip("1 10:30", "1 10:15");
    await neverAskedAgain(j, "1 10:15", "1 10:30");
  });

  it("still open", async () => {
    const j = await start(twins, []);
    expect(naming(await j.asked("1 10:30"), "1 10:15")).toEqual(
      expect.arrayContaining(["list", "card", "today", "slots", "reminders"]),
    );
  });
});
