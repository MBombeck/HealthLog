/**
 * Two plans counted from the last dose, or one beside a plan by the calendar.
 * A take of one plan moves the other's open dose for every reader. Tapped under
 * its name it is still that dose: it was answered with the other plan's take,
 * stored nowhere and gone from every surface.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  daily,
  fromLast,
  neverAskedAgain,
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

const ALREADY = { stored: null, alreadyTaken: true };
const stored = (slot: string) => ({ stored: slot, alreadyTaken: false });
const CASES = [
  [3, 7],
  [7, 3],
  [7, 7],
  [1, 7],
].flatMap(([early, late]) =>
  (["page", "batch"] as Way[]).map((way) => ({
    way,
    early,
    late,
    plans: [fromLast(early!, "08:00"), fromLast(late!, "09:00")],
  })),
);

describe("a named dose is open for its own plan", () => {
  it.each(CASES)(
    "both first doses, every $early and $late days, $way",
    async ({ way, plans }) => {
      const j = await start(plans, []);
      expect(await j.take(way, "1 08:03", "1 08:00")).toEqual(
        stored("1 08:00"),
      );
      expect(await j.take(way, "1 09:03", "1 09:00")).toEqual(
        stored("1 09:00"),
      );
      await neverAskedAgain(j, "1 09:00", "1 09:03");
      await neverAskedAgain(j, "1 08:00", "1 09:03");
      expect(await j.take(way, "1 09:43", "1 09:00")).toEqual(ALREADY);
      expect(await j.take(way, "1 09:44", "1 08:00")).toEqual(ALREADY);
      expect(await j.take(way, "1 12:30", "1 09:00")).toEqual(ALREADY);
    },
  );

  it.each(CASES)(
    "the later one first, every $early and $late days, $way",
    async ({ way, plans }) => {
      const j = await start(plans.toReversed(), []);
      expect(await j.take(way, "1 09:01", "1 09:00")).toEqual(
        stored("1 09:00"),
      );
      expect(await j.take(way, "1 09:03", "1 08:00")).toEqual(
        stored("1 08:00"),
      );
      expect(await j.take(way, "1 09:05", "1 09:00")).toEqual(ALREADY);
      expect(await j.take(way, "1 09:06", "1 08:00")).toEqual(ALREADY);
    },
  );

  it.each(CASES)(
    "sent late and out of order, every $early and $late days, $way",
    async ({ way, plans }) => {
      const j = await start(plans, []);
      expect(await j.take(way, "1 09:02", "1 09:00")).toEqual(
        stored("1 09:00"),
      );
      expect(await j.take(way, "1 08:04", "1 08:00")).toEqual(
        stored("1 08:00"),
      );
      expect(await j.take(way, "1 08:06", "1 08:00")).toEqual(ALREADY);
    },
  );

  it.each(["page", "batch"] as Way[])(
    "a week in, the dose the other plan moved, %s",
    async (way) => {
      const j = await start([fromLast(7, "08:00"), fromLast(7, "09:00")], []);
      for (const day of [1, 8]) {
        for (const time of ["08:00", "09:00"]) {
          const slot = `${day} ${time}`;
          expect(await j.take(way, slot.replace(":00", ":20"), slot)).toEqual(
            stored(slot),
          );
        }
      }
    },
  );

  it.each(["page", "batch"] as Way[])(
    "beside a daily tablet, named hours ahead, %s",
    async (way) => {
      const j = await start([daily("08:00"), fromLast(7, "12:00")], []);
      expect(await j.take(way, "1 08:00", "1 08:00")).toEqual(
        stored("1 08:00"),
      );
      expect(await j.take(way, "1 09:30", "1 12:00")).toEqual(
        stored("1 12:00"),
      );
      expect(await j.take(way, "1 12:05", "1 12:00")).toEqual(ALREADY);
    },
  );

  it("after an extra dose", async () => {
    const j = await start([fromLast(3, "08:00"), fromLast(7, "09:00")], []);
    await j.extra("1 08:30");
    expect(await j.take("page", "1 09:00", "1 09:00")).toMatchObject({
      stored: "1 09:00",
    });
  });
});

describe("a take without a name, the other plan's dose is open", () => {
  const plans = [fromLast(3, "08:00"), fromLast(7, "09:00")];
  const ways = ["page", "batch"] as Way[];

  it.each(ways)("is that dose, %s", async (way) => {
    const j = await start(plans, []);
    await j.take(way, "1 08:02", "1 08:00");
    expect(await j.take(way, "1 09:20")).toEqual(stored("1 09:00"));
    await neverAskedAgain(j, "1 09:00", "1 09:20");
    expect(await j.take(way, "1 09:24")).toEqual(ALREADY);
    // A second phone still names it.
    expect(await j.take(way, "1 09:45", "1 09:00")).toEqual(ALREADY);
  });

  it.each(ways)("neither take has a name, %s", async (way) => {
    const j = await start(plans, []);
    expect(await j.take(way, "1 08:02")).toEqual(stored("1 08:00"));
    expect(await j.take(way, "1 09:20")).toEqual(stored("1 09:00"));
    // Nothing else is open: two hours again.
    expect(await j.take(way, "1 10:20")).toEqual(ALREADY);
  });

  // Chosen: the same tablet recorded twice reads as the other plan's dose, and
  // the answer carries the slot it was filed on. Refusing it lost real doses.
  it.each(ways)(
    "the same tablet recorded twice, over five minutes apart, %s",
    async (way) => {
      const j = await start(plans, []);
      await j.take(way, "1 08:02", "1 08:00");
      expect(await j.take(way, "1 08:06")).toEqual(ALREADY);
      expect(await j.take(way, "1 08:10")).toEqual(stored("1 09:00"));
    },
  );
});

describe("what stays as it was", () => {
  const plans = [fromLast(3, "08:00"), fromLast(7, "09:00")];

  it("two plans on one minute are one dose", async () => {
    const j = await start([fromLast(3, "08:00"), fromLast(7, "08:00")], []);
    await j.take("page", "1 08:03", "1 08:00");
    expect(await j.take("page", "1 08:30", "1 08:00")).toEqual(ALREADY);
  });

  it("no name, no other dose is open: the two-hour rule", async () => {
    const j = await start([fromLast(3, "08:00"), fromLast(7, "20:00")], []);
    await j.take("page", "1 08:03", "1 08:00");
    expect(await j.take("page", "1 09:03")).toEqual(ALREADY);
    expect((await j.take("page", "1 10:30")).stored).not.toBeNull();
  });

  it("the same tap twice at one moment is one take", async () => {
    const j = await start(plans, []);
    await j.take("page", "1 08:03", "1 08:00");
    await Promise.all([
      j.take("page", "1 09:03", "1 09:00"),
      j.take("page", "1 09:03", "1 09:00"),
    ]);
    const rows = await getPrismaClient().medicationIntakeEvent.count({
      where: { takenAt: { not: null }, deletedAt: null },
    });
    expect(rows).toBe(2);
  });
});
