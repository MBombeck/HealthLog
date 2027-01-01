/**
 * Every dose taken when needed is recorded, on a medication for as needed and
 * beside a plan. One beside a weekly plan was answered with the weekly dose and
 * not stored. Two taps within a minute are one (`as-needed-doses-stored`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { markMedicationTaken } from "@/lib/telegram-dose-writes";

import {
  at,
  daily,
  fromLast,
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

const asNeeded: Plan = { times: ["09:00"], asNeeded: true };
const WAYS = ["page", "batch"] as Way[];
const taken = () =>
  getPrismaClient().medicationIntakeEvent.count({
    where: { takenAt: { not: null }, deletedAt: null },
  });

describe("a medication for as needed", () => {
  const each = [
    ["with a plan row", [asNeeded]],
    ["without one", []],
  ] as Array<[string, Plan[]]>;
  const journey = async (plans: Plan[]) => {
    const j = await start(plans, []);
    if (plans.length === 0) {
      await getPrismaClient().medication.updateMany({
        data: { asNeeded: true },
      });
    }
    return j;
  };

  it.each(each)("doses minutes apart, %s", async (_name, plans) => {
    const j = await journey(plans);
    let count = 0;
    for (const [day, dose] of [
      [1, (when: string) => j.take("page", when)],
      [2, (when: string) => j.take("batch", when)],
      [3, (when: string) => j.take("page", when, when)],
      [4, (when: string) => j.extra(when)],
    ] as const) {
      for (const time of ["14:00", "14:02", "14:04"]) {
        expect(await dose(`${day} ${time}`)).toMatchObject({
          alreadyTaken: false,
        });
        expect(await taken()).toBe(++count);
      }
    }
  });

  it("the same request twice is one dose", async () => {
    const j = await journey([asNeeded]);
    // The batch of the kit sends one key per moment.
    await j.take("batch", "1 14:00");
    await j.take("batch", "1 14:00");
    expect(await taken()).toBe(1);
    await j.sentTwice("1 15:00");
    expect(await taken()).toBe(2);
  });
});

describe.each([
  ["a weekly plan", fromLast(7, "08:00")],
  ["a daily plan", daily("08:00")],
])("beside %s", (_name, plan) => {
  it.each(WAYS)("doses without a name are stored, %s", async (way) => {
    const j = await start([plan, asNeeded], []);
    await j.take("page", "1 08:02", "1 08:00");
    let count = 1;
    for (const when of ["1 09:10", "1 14:00", "1 14:04", "1 14:06"]) {
      expect(await j.take(way, when)).toMatchObject({ alreadyTaken: false });
      expect(await taken()).toBe(++count);
    }
    // The planned dose under its name is still the one recorded.
    expect(await j.take(way, "1 15:00", "1 08:00")).toEqual({
      stored: null,
      alreadyTaken: true,
    });
    expect(await taken()).toBe(count);
  });

  it("a tap in Telegram is stored", async () => {
    const j = await start([plan, asNeeded], []);
    await j.take("page", "1 08:02", "1 08:00");
    const medication = await getPrismaClient().medication.findFirstOrThrow();
    for (const [n, when] of ["1 14:00", "1 14:01"].entries()) {
      vi.setSystemTime(at(when));
      // Delivered twice under one key.
      for (let copy = 0; copy < 2; copy++) {
        await markMedicationTaken(
          medication.userId,
          medication.id,
          `telegram-${n}`,
          "en",
          "Europe/Berlin",
        );
      }
      expect(await taken()).toBe(n + 2);
    }
  });
});

describe.each([
  ["a daily plan", [daily("08:00")]],
  ["a weekly plan", [fromLast(7, "08:00")]],
  ["a daily beside a weekly", [daily("08:00"), fromLast(7, "20:00")]],
])("%s and none for as needed", (_name, plans) => {
  it.each(WAYS)("a second tap stays one dose, %s", async (way) => {
    const j = await start(plans, []);
    await j.take("page", "1 08:02", "1 08:00");
    for (const when of ["1 08:03", "1 08:10", "1 09:30"]) {
      expect(await j.take(way, when)).toEqual({
        stored: null,
        alreadyTaken: true,
      });
    }
    expect(await taken()).toBe(1);
  });
});
