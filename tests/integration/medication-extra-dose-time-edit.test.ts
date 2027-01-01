/**
 * A take recorded as an extra dose stays one when its time is corrected. The
 * new time fell into the window of the planned dose, and that one was no longer
 * asked for. Assigning it is what turns it into the planned dose.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { daily, fromLast, naming, onDays, start } from "../kit/dose-journey";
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

const open = ["list", "card", "today", "dashboard", "reminders"];

it.each([
  ["daily", [daily("21:00")]],
  ["weekly", [fromLast(7, "21:00")]],
  ["on Wednesdays", [onDays("WE", "21:00")]],
  ["daily beside a weekly", [daily("21:00"), fromLast(7, "09:00")]],
])("the planned dose is still asked for, %s", async (name, plans) => {
  // A plan counted from the last dose moves with every take, an extra one too.
  const isMoved = name === "weekly";
  const j = await start(plans, []);
  if (plans.length > 1) await j.take("page", "1 09:00", "1 09:00");
  await j.asked("1 20:05");
  await j.extra("1 20:10");
  expect(await j.correct("1 21:40", "1 20:10", "1 20:25")).toMatchObject({
    stored: "1 20:25",
  });
  const row = await getPrismaClient().medicationIntakeEvent.findFirstOrThrow({
    where: { deletedAt: null },
    orderBy: { takenAt: { sort: "desc", nulls: "last" } },
  });
  expect(row.attributionSource).toBe("USER_PIN");
  if (!isMoved) {
    expect(naming(await j.asked("1 21:45"), "1 21:00")).toEqual(
      expect.arrayContaining(open),
    );
  }
});

it("assigned, it is the planned dose, and released an extra one again", async () => {
  const j = await start([daily("21:00")], []);
  await j.asked("1 20:05");
  await j.extra("1 20:10");
  expect(await j.assign("1 21:40", "1 20:10", "1 21:00")).toMatchObject({
    stored: "1 21:00",
  });
  expect(naming(await j.asked("1 21:45"), "1 21:00")).toEqual([]);
  // Released at 20:10 the clock finds the dose whose window holds it.
  await j.assign("1 21:50", "1 20:10", null);
  expect(
    await getPrismaClient().medicationIntakeEvent.count({
      where: { deletedAt: null, takenAt: { not: null } },
    }),
  ).toBe(1);
});
