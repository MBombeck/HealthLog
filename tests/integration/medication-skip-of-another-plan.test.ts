/**
 * A skipped tablet says nothing about the dose of a plan counted from the
 * last one. It moved that plan on: with 08:00 skipped, the dose due the same
 * evening got no reminder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { daily, fromLast, naming, start } from "../kit/dose-journey";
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

const OPEN = ["list", "today", "dashboard", "lockScreen", "reminders"];

describe("a dose skipped on another plan", () => {
  it("the day before, counted from a recorded dose", async () => {
    const j = await start(
      [daily("08:00", "20:00"), fromLast(2, "21:00")],
      ["1 21:00"],
    );
    for (const dose of ["2 08:00", "2 20:00", "3 08:00", "3 20:00"]) {
      await j.skip(dose, dose);
    }
    expect(naming(await j.asked("3 22:30"), "3 21:00")).toEqual(
      expect.arrayContaining(OPEN),
    );
  });

  it("no take yet, the rolling dose due the same evening", async () => {
    const j = await start([daily("08:00", "20:00"), fromLast(2, "21:00")], []);
    await j.skip("1 08:10", "1 08:00");
    await j.skip("1 20:10", "1 20:00");
    expect(naming(await j.asked("1 22:30"), "1 21:00")).toEqual(
      expect.arrayContaining(OPEN),
    );
  });

  it("a skip on no slot still answers the open dose", async () => {
    const j = await start([daily("08:00", "20:00"), fromLast(2, "21:00")], []);
    await j.skip("1 20:10", "1 20:00");
    await j.skip("1 21:40", "1 21:40");
    expect(naming(await j.asked("1 22:30"), "1 21:00")).toEqual([]);
  });

  it("its own skip still moves the plan on", async () => {
    const j = await start([daily("08:00", "20:00"), fromLast(2, "21:00")], []);
    await j.skip("1 20:10", "1 20:00");
    await j.skip("1 21:10", "1 21:00");
    expect(naming(await j.asked("1 22:30"), "1 21:00")).toEqual([]);
    await j.skip("3 08:10", "3 08:00");
    await j.skip("3 20:10", "3 20:00");
    expect(naming(await j.asked("3 22:30"), "3 21:00")).toContain("reminders");
  });

  it("one plan alone: a skip beside its minute counts as before", async () => {
    const j = await start([fromLast(2, "21:00")], []);
    await j.skip("1 21:40", "1 21:20");
    expect(naming(await j.asked("1 22:30"), "1 21:00")).toEqual([]);
  });
});
