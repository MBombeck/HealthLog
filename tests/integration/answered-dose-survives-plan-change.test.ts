/**
 * A dose answered before its plan is changed to another kind stays answered,
 * and one still open at the change can be answered by its name. The list asked
 * again for a tablet taken two hours early, and for the injection of the
 * morning, minutes after the plan was changed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import {
  at,
  daily,
  fromLast,
  naming,
  onDays,
  run,
  start,
  type Journey,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

const workdays = (time: string) => onDays("MO,WE,FR", time);

async function isAskedNowhere(j: Journey, dose: string, times: string[]) {
  for (const now of times) {
    expect(naming(await j.asked(now), dose), now).toEqual([]);
  }
}

// 8 July 2026 is a Wednesday.
describe("a dose answered before the change", () => {
  it("taken early, one daily plan of two goes to the last dose", async () => {
    const j = await start(
      [daily("08:00"), daily("20:00")],
      [...run("08:00", 1, 8), ...run("20:00", 1, 7)],
    );
    expect((await j.take("page", "8 17:42", "8 20:00")).stored).toBe("8 20:00");
    await j.change("8 17:44", [daily("08:00"), fromLast(7, "20:00")]);
    await isAskedNowhere(j, "8 20:00", ["8 17:45", "8 20:05", "9 07:00"]);
    expect((await j.asked("15 20:05")).list).toBe("15 20:00");
  });

  it("skipped early, one daily plan of two goes to the last dose", async () => {
    const j = await start(
      [daily("08:00"), daily("20:00")],
      [...run("08:00", 1, 8), ...run("20:00", 1, 7)],
    );
    await j.skip("8 17:42", "8 20:00");
    await j.change("8 17:44", [daily("08:00"), fromLast(7, "20:00")]);
    await isAskedNowhere(j, "8 20:00", ["8 17:45", "8 20:05", "9 07:00"]);
  });

  it("taken early, beside a plan counted from the last dose", async () => {
    const j = await start(
      [workdays("22:00"), fromLast(4, "07:30")],
      ["1 22:00", "3 22:00", "6 22:00", "4 07:30"],
    );
    await j.take("page", "8 20:14", "8 22:00");
    await j.change("8 20:18", [fromLast(7, "22:00"), fromLast(4, "07:30")]);
    await isAskedNowhere(j, "8 22:00", ["8 20:20", "8 22:05", "9 07:00"]);
    expect((await j.asked("8 22:05")).list).toBe("8 07:30");
  });

  it.each([
    ["the same time", workdays("09:00"), "8 09:00", "10 09:00"],
    ["a later time that day", daily("20:00"), "8 20:00", "9 20:00"],
  ])(
    "counted from the last one and gone to fixed days, %s",
    async (_what, next, same, due) => {
      const j = await start([fromLast(7, "09:00")], ["1 09:00"]);
      await j.take("page", "8 07:57", "8 09:00");
      await j.change("8 07:59", [next]);
      await isAskedNowhere(j, same, ["8 08:00", "8 09:30", "8 20:05"]);
      expect((await j.asked("8 20:05")).list).toBe(due);
    },
  );

  it("counted from the last one beside a daily plan, gone to fixed days", async () => {
    const j = await start(
      [daily("21:00"), fromLast(7, "09:00")],
      [...run("21:00", 1, 7), "1 09:00"],
    );
    await j.take("page", "8 07:57", "8 09:00");
    await j.change("8 07:59", [daily("21:00"), workdays("09:00")]);
    await isAskedNowhere(j, "8 09:00", ["8 08:00", "8 09:30", "8 20:05"]);
    expect((await j.asked("8 21:05")).list).toBe("8 21:00");
  });

  it("taken early, and the fixed days change", async () => {
    const j = await start([daily("20:00")], run("20:00", 1, 7));
    await j.take("page", "8 17:42", "8 20:00");
    await j.change("8 17:44", [workdays("20:00")]);
    await isAskedNowhere(j, "8 20:00", ["8 17:45", "8 20:05", "9 07:00"]);
  });

  it("skipped, and the interval gets shorter", async () => {
    const j = await start([fromLast(7, "08:00")], ["1 08:00"]);
    await j.skip("8 11:35", "8 08:00");
    await j.change("8 13:05", [fromLast(1, "08:00")]);
    await isAskedNowhere(j, "8 08:00", ["8 13:10", "8 22:00", "9 07:00"]);
    expect((await j.asked("9 08:05")).list).toBe("9 08:00");
  });

  it("skipped, and the interval gets shorter the next evening", async () => {
    const j = await start(
      [fromLast(2, "20:00")],
      ["2 20:00", "4 20:00", "6 20:00"],
    );
    await j.skip("8 22:55", "8 20:00");
    await j.change("9 18:00", [fromLast(1, "20:00")]);
    await isAskedNowhere(j, "8 20:00", ["9 18:05", "9 20:05"]);
    expect((await j.asked("9 20:05")).list).toBe("9 20:00");
  });
});

// The next take has a window a day wide, which drew the dose before it off.
describe("a late dose with another one recorded after the change", () => {
  it.each([
    ["8 22:25", daily("20:00"), fromLast(3, "08:00"), "8 20:00"],
    ["8 11:30", daily("08:00"), fromLast(3, "08:00"), "8 08:00"],
    ["8 22:25", onDays("WE", "20:00"), fromLast(7, "20:00"), "8 20:00"],
  ])("taken at %s", async (taken, before, after, due) => {
    const time = due.slice(2);
    const days = before.days ? [`1 ${time}`] : run(time, 1, 7);
    const j = await start([before], days);
    await j.take("page", taken, due);
    await j.change("8 23:10", [after]);
    for (const now of ["8 23:42", "9 12:00"]) {
      const prisma = getPrismaClient();
      await prisma.medicationIntakeEvent.create({
        data: {
          userId: j.user.id,
          medicationId: j.medicationId,
          scheduledFor: at(now),
          takenAt: at(now),
          source: "IMPORT",
        },
      });
      await isAskedNowhere(j, due, [now]);
      const { rows } = await j.history(now);
      expect(
        rows.find((row) => row.at === at(due).toISOString()),
      ).toMatchObject({
        kind: "slot",
        intake: { takenAt: at(taken).toISOString() },
      });
    }
  });
});

describe("an extra dose before the change", () => {
  // Saturday 4 July 2026.
  it.each([
    ["daily", daily("20:00"), "4 20:00"],
    ["twice a day", daily("12:00", "20:00"), "4 12:00"],
    ["on fixed days", onDays("WE,SA", "20:00"), "4 20:00"],
  ])("answers no dose of the new plan, %s", async (_name, next, due) => {
    const j = await start([fromLast(7, "09:00")], ["1 09:00"]);
    await j.extra("4 09:10");
    await j.change("4 10:05", [next]);
    const now = due.replace(":00", ":05");
    expect(await j.asked(now)).toMatchObject({ list: due, reminders: [due] });
    expect((await j.asked(now)).today).toContain(due);
  });
});

describe("a dose taken and undone after the change", () => {
  it("is due again, beside a plan added that day", async () => {
    const plans = [daily("08:00"), fromLast(7, "09:00")];
    const j = await start(plans, [...run("08:00", 1, 8), "1 09:00"]);
    await j.change("8 10:10", [...plans, fromLast(3, "12:00")]);
    await j.take("page", "8 11:40", "8 09:00");
    expect(naming(await j.asked("8 11:41"), "8 09:00")).toEqual([]);
    await j.undo("8 11:42", "8 11:40");
    const asked = await j.asked("8 11:45");
    expect(asked).toMatchObject({ list: "8 09:00", reminders: ["8 09:00"] });
    expect(asked.today).toContain("8 09:00");
  });
});

describe("a dose open at the change to fixed days", () => {
  const world = () =>
    start(
      [workdays("22:00"), fromLast(4, "07:30")],
      ["1 22:00", "3 22:00", "6 22:00", "8 22:00", "4 07:30"],
    );

  it("is the first dose of the new plan, and skipped by its old name", async () => {
    const j = await world();
    await j.change("10 02:15", [workdays("22:00"), workdays("07:30")]);
    expect((await j.asked("10 02:16")).list).toBe("10 07:30");
    await j.skip("10 02:20", "8 07:30");
    for (const dose of ["8 07:30", "10 07:30"]) {
      await isAskedNowhere(j, dose, ["10 02:21", "10 07:35", "11 09:00"]);
    }
  });

  it("is taken by its old name, on every way", async () => {
    for (const way of ["page", "batch", "pin"] as const) {
      await truncateAllTables(getPrismaClient());
      const j = await world();
      await j.change("10 02:15", [workdays("22:00"), workdays("07:30")]);
      const { stored } =
        way === "pin"
          ? await j.pin("10 02:20", "8 07:30")
          : await j.take(way, "10 02:20", "8 07:30");
      expect(stored, way).toBe("10 07:30");
      for (const dose of ["8 07:30", "10 07:30"]) {
        await isAskedNowhere(j, dose, ["10 02:21", "10 07:35", "11 09:00"]);
      }
    }
  });

  it("is due once for a single plan too", async () => {
    const j = await start([fromLast(7, "09:00")], ["1 09:00"]);
    await j.change("8 12:00", [workdays("20:00")]);
    expect((await j.asked("8 12:05")).list).toBe("8 20:00");
    expect((await j.take("page", "8 12:10", "8 09:00")).stored).toBe("8 20:00");
    for (const dose of ["8 09:00", "8 20:00"]) {
      await isAskedNowhere(j, dose, ["8 12:11", "8 20:05", "9 09:00"]);
    }
  });

  it("stays open where the new plan has no dose that day", async () => {
    const j = await start([fromLast(7, "09:00")], ["1 09:00"]);
    await j.change("8 12:00", [onDays("MO,FR", "20:00")]);
    expect((await j.asked("8 12:05")).list).toBe("8 09:00");
    expect((await j.take("page", "8 12:10", "8 09:00")).stored).toBe("8 09:00");
    await isAskedNowhere(j, "8 09:00", ["8 12:11", "9 09:00"]);
    expect((await j.asked("10 20:05")).list).toBe("10 20:00");
  });
});

describe("a dose of a fixed plan since removed", () => {
  it.each([
    ["page", daily("21:00"), run("21:00", 1, 7), "8 21:00"],
    [
      "batch",
      daily("08:00", "20:00"),
      [...run("08:00", 1, 8), ...run("20:00", 1, 7)],
      "8 20:00",
    ],
  ] as const)(
    "recorded late leaves the other plan's dose open, %s",
    async (way, gone, taken, dose) => {
      const j = await start(
        [gone, fromLast(7, "09:00")],
        [...taken, "1 09:00"],
      );
      await j.change("8 21:30", [fromLast(7, "09:00")]);
      expect((await j.take(way, "8 21:45", dose)).stored).toBe(dose);
      expect((await j.asked("8 21:46")).list).toBe("8 09:00");
      expect((await j.asked("9 12:00")).list).toBe("8 09:00");
    },
  );
});
