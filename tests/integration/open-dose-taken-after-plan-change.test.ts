/**
 * The dose was open, its plan changed to a daily one whose time had passed, and
 * the person takes it an hour later: it is that dose, taken, in the history and
 * in the adherence rate. It stood there as an extra one, and the dose itself
 * was gone, neither taken nor missed.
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
  start,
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

const PLANS: Array<[string, Plan, string[]]> = [
  ["every 2 days", fromLast(2, "08:00"), ["4 08:00", "6 08:00"]],
  ["every 7 days", fromLast(7, "08:00"), ["1 08:00"]],
  ["every 7 days, the first dose", fromLast(7, "08:00"), []],
  ["on Wednesdays", onDays("WE", "08:00"), ["1 08:00"]],
];

describe.each(PLANS)("%s", (name, before, taken) => {
  const first = taken.length === 0;
  const day = first ? "1" : "8";
  describe.each(["07:00", "08:00", "18:00"])("to daily %s", (time) => {
    it.each([
      ["page", "12:05", true],
      ["page", "21:30", true],
      ["page", "12:05", false],
      ["batch", "21:30", false],
      ["batch", "12:05", true],
    ] as const)("%s at %s, named %s", async (way, when, isNamed) => {
      const j = await start([before], taken);
      await j.asked(`${day} 07:30`);
      await j.change(`${day} 11:40`, [daily(time)]);
      await j.take(way, `${day} ${when}`, isNamed ? `${day} 08:00` : undefined);
      const ofDay = async (at: string) =>
        (await j.history(at)).rows
          .filter((row) => clockOf(row.at).startsWith(`${day} `))
          .map((row) => [row.kind, clockOf(row.intake?.takenAt ?? null)]);
      const expected = [["slot", `${day} ${when}`]];
      expect(await ofDay(`${day} 23:00`), name).toEqual(expected);
      const next = String(Number(day) + 1);
      const { today } = await j.asked(`${next} 06:30`);
      expect(today).toEqual([`${next} ${time}`]);
      // The next dose, taken, leaves the one before as it is.
      await j.take("page", `${next} ${time}`, `${next} ${time}`);
      expect(await ofDay(`${next} 23:00`)).toEqual(expected);
    });
  });
});

it("left open, it stays missed once the next dose is taken", async () => {
  const j = await start([fromLast(2, "08:00")], ["4 08:00", "6 08:00"]);
  await j.change("8 11:40", [daily("08:00")]);
  const missed = async (when: string) =>
    (await j.history(when)).rows
      .filter((row) => row.status === "missed")
      .map((row) => clockOf(row.at));
  expect(await missed("9 07:00")).toEqual(["8 08:00"]);
  await j.take("page", "9 08:02", "9 08:00");
  expect(await missed("9 09:00")).toEqual(["8 08:00"]);
});
