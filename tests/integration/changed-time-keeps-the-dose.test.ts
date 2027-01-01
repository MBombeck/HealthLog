/**
 * A plan of fixed days whose time or weekday is changed. The day's dose goes
 * over to the new time, taken, skipped or open: asked for again after the
 * change it would be taken twice, and dropped it would be missed.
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
  neverAskedAgain,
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

const mornings = run("08:00", 1, 7);

/** Every surface that names a next dose names this one. */
async function expectNext(j: Journey, now: string, dose: string) {
  const { list, card, dashboard } = await j.asked(now);
  expect({ list, card, dashboard }, now).toEqual({
    list: dose,
    card: dose,
    dashboard: dose,
  });
}

/** Nothing but this dose is open now, and it is reminded. */
async function expectOpen(j: Journey, now: string, dose: string) {
  const asked = await j.asked(now);
  expect(asked, now).toMatchObject({
    list: dose,
    today: [dose],
    reminders: [dose],
  });
  expect([asked.card, asked.cardBehind], now).toContain(dose);
}

describe("another time on the same day", () => {
  it.each(["page", "batch"] as const)(
    "a dose taken before the change is not asked for at the new time, %s",
    async (way) => {
      const j = await start([daily("08:00")], mornings);
      await j.take(way, "8 08:05", "8 08:00");
      await j.change("8 08:30", [daily("09:00")]);
      await neverAskedAgain(j, "8 09:00", "8 08:31");
      await neverAskedAgain(j, "8 08:00", "8 08:31");
      await expectNext(j, "8 12:00", "9 09:00");
      // An app that was offline sends it once more.
      expect(await j.take("page", "8 09:10", "8 08:00")).toMatchObject({
        alreadyTaken: true,
      });
    },
  );

  it("nor one skipped", async () => {
    const j = await start([daily("08:00")], mornings);
    await j.skip("8 08:05", "8 08:00");
    await j.change("8 08:30", [daily("09:00")]);
    await neverAskedAgain(j, "8 09:00", "8 08:31");
    await expectNext(j, "8 12:00", "9 09:00");
  });

  it("nor one from another app's list, taken minutes beside it", async () => {
    const j = await start([daily("08:00")], [...mornings, "8 08:12"]);
    await j.change("8 08:30", [daily("09:00")]);
    await neverAskedAgain(j, "8 09:00", "8 08:31");
  });

  it.each(["page", "batch"] as const)(
    "an open dose is due once, and the old time still names it, %s",
    async (way) => {
      const j = await start([daily("20:00")], run("20:00", 1, 7));
      await j.change("8 20:30", [daily("21:00")]);
      await expectOpen(j, "8 21:05", "8 21:00");
      expect((await j.take(way, "8 21:10", "8 20:00")).stored).toBe("8 21:00");
      await neverAskedAgain(j, "8 21:00", "8 21:10");
      await neverAskedAgain(j, "8 20:00", "8 21:10");
      await expectNext(j, "8 21:11", "9 21:00");
    },
  );

  it("an open dose whose new time had passed is due at once", async () => {
    const j = await start([daily("10:00")], run("10:00", 1, 7));
    await j.change("8 10:20", [daily("09:30")]);
    await expectOpen(j, "8 10:31", "8 09:30");
    await j.take("page", "8 10:40", "8 09:30");
    await neverAskedAgain(j, "8 09:30", "8 10:40");
    await expectNext(j, "8 10:41", "9 09:30");
  });

  it.each([
    ["8 11:00", "8 11:55"],
    ["8 11:45", "8 11:55"],
  ])(
    "put on an earlier time late in its window, it stays open, %s",
    async (now, late) => {
      const j = await start([daily("08:00")], mornings);
      expect((await j.asked(now)).list).toBe("8 08:00");
      await j.change(now, [daily("07:00")]);
      await expectOpen(j, late, "8 07:00");
      await j.change(late, [daily("06:30")]);
      await expectOpen(j, "8 11:57", "8 06:30");
      expect((await j.take("page", "8 11:58", "8 08:00")).stored).toBe(
        "8 06:30",
      );
      await neverAskedAgain(j, "8 06:30", "8 11:58");
      await expectNext(j, "8 11:59", "9 06:30");
    },
  );

  it("a dose missed before the change stays missed", async () => {
    const j = await start([daily("08:00")], mornings);
    await j.change("8 14:30", [daily("09:00")]);
    await expectNext(j, "8 14:31", "9 09:00");
    expect((await j.asked("8 14:31")).reminders).toEqual([]);
  });

  it("and can still be taken at a time to come", async () => {
    const j = await start([daily("08:00")], mornings);
    await j.change("8 14:30", [daily("20:00")]);
    await expectOpen(j, "8 20:05", "8 20:00");
  });

  it("put on an earlier time, it ends where it would have", async () => {
    const j = await start([daily("08:00")], mornings);
    await j.change("8 11:00", [daily("07:00")]);
    await expectNext(j, "8 12:30", "9 07:00");
    expect((await j.take("page", "8 14:00", "8 07:00")).stored).toBe("8 07:00");
  });

  it("an evening dose put on a morning long past is due at once", async () => {
    const j = await start([daily("20:00")], run("20:00", 1, 7));
    await j.change("8 14:00", [daily("07:00")]);
    await expectOpen(j, "8 14:31", "8 07:00");
    await j.take("page", "8 14:40", "8 07:00");
    await neverAskedAgain(j, "8 07:00", "8 14:40");
  });

  it("and so is one that was still to come", async () => {
    const j = await start([daily("20:00")], run("20:00", 1, 7));
    await j.change("8 12:00", [daily("11:30")]);
    await expectOpen(j, "8 12:31", "8 11:30");
    await neverAskedAgain(j, "8 20:00", "8 12:31");
  });

  it("a dose taken ahead of a time that had not come", async () => {
    const j = await start([daily("20:00")], run("20:00", 1, 7));
    await j.take("page", "8 18:00", "8 20:00");
    await j.change("8 18:10", [daily("21:00")]);
    await neverAskedAgain(j, "8 21:00", "8 18:11");
    await expectNext(j, "8 18:12", "9 21:00");
  });

  it("taken and undone after the change it is due at the new time", async () => {
    const j = await start([daily("08:00")], mornings);
    await j.take("page", "8 08:05", "8 08:00");
    await j.change("8 08:30", [daily("09:00")]);
    await j.undo("8 09:05", "8 08:05");
    await expectOpen(j, "8 09:06", "8 09:00");
  });

  it("changed and changed back, it is as before", async () => {
    const j = await start([daily("08:00")], mornings);
    const taken = await j.take("page", "8 08:00", "8 08:00");
    await j.change("8 08:30", [daily("09:00")]);
    await j.change("8 08:40", [daily("08:00")]);
    const row = await getPrismaClient().medicationIntakeEvent.findFirst({
      where: { medicationId: j.medicationId },
      orderBy: { takenAt: "desc" },
    });
    expect(row).toMatchObject({ attributionSource: "AUTO" });
    expect(row?.scheduledFor).toEqual(row?.takenAt);
    expect(taken.stored).toBe("8 08:00");
    await neverAskedAgain(j, "8 08:00", "8 08:41");
    await neverAskedAgain(j, "8 09:00", "8 08:41");
    await expectNext(j, "8 08:42", "9 08:00");
  });

  it("changed and changed back, an open dose is open again", async () => {
    const j = await start([daily("08:00")], mornings);
    await j.change("8 08:20", [daily("09:00")]);
    await j.change("8 08:25", [daily("08:00")]);
    await expectOpen(j, "8 08:31", "8 08:00");
    await j.take("page", "8 08:40", "8 09:00");
    await neverAskedAgain(j, "8 08:00", "8 08:40");
  });
});

describe("one of several times", () => {
  const plan = daily("08:00", "12:00", "20:00");
  const taken = [...mornings, ...run("12:00", 1, 7), ...run("20:00", 1, 7)];

  it("moves alone", async () => {
    const j = await start([plan], [...taken, "8 08:00"]);
    await j.take("page", "8 12:02", "8 12:00");
    await j.change("8 12:10", [daily("08:00", "13:00", "20:00")]);
    await neverAskedAgain(j, "8 08:00", "8 12:11");
    await neverAskedAgain(j, "8 13:00", "8 12:11");
    await expectNext(j, "8 13:05", "8 20:00");
  });

  it("is matched in the order of the day", async () => {
    const j = await start(
      [daily("08:00", "12:00")],
      [...mornings, ...run("12:00", 1, 7)],
    );
    await j.take("page", "8 08:02", "8 08:00");
    await j.change("8 08:10", [daily("11:00", "20:00")]);
    await neverAskedAgain(j, "8 11:00", "8 08:11");
    await expectNext(j, "8 11:05", "8 20:00");
  });

  it("is asked for when it was added", async () => {
    const j = await start([daily("08:00")], mornings);
    await j.take("page", "8 08:02", "8 08:00");
    await j.change("8 08:10", [daily("08:00", "12:00")]);
    await expectOpen(j, "8 12:05", "8 12:00");
  });

  it("is asked for nowhere when it was taken off", async () => {
    const j = await start(
      [daily("08:00", "20:00")],
      [...mornings, ...run("20:00", 1, 7)],
    );
    await j.change("8 08:10", [daily("20:00")]);
    await neverAskedAgain(j, "8 08:00", "8 08:11");
    await expectOpen(j, "8 20:05", "8 20:00");
  });
});

/** 6 July 2026 is a Monday. */
describe("another weekday", () => {
  const monday = onDays("MO", "08:00");
  const fortnight = (day: string) => onDays(`${day};INTERVAL=2`, "08:00");

  it("leaves out a first date close to the last take", async () => {
    const j = await start([monday], []);
    await j.take("page", "6 08:05", "6 08:00");
    await j.change("6 10:00", [onDays("TU", "08:00")]);
    await neverAskedAgain(j, "7 08:00", "7 06:00");
    await expectNext(j, "6 10:01", "14 08:00");
    await expectNext(j, "8 10:01", "14 08:00");
    await expectOpen(j, "14 08:05", "14 08:00");
  });

  it("keeps a first date far enough from it", async () => {
    const j = await start([monday], []);
    await j.take("page", "6 08:05", "6 08:00");
    await j.change("6 10:00", [onDays("SU", "08:00")]);
    await expectNext(j, "6 10:01", "12 08:00");
    await expectOpen(j, "12 08:05", "12 08:00");
  });

  it("of every other week too", async () => {
    const j = await start([fortnight("MO")], []);
    await j.take("page", "13 08:05", "13 08:00");
    await j.change("13 10:00", [fortnight("WE")]);
    await neverAskedAgain(j, "15 08:00", "15 06:00");
    await expectNext(j, "15 10:01", "29 08:00");
  });

  it.each([
    ["7 08:00", "15 08:00"],
    ["9 08:00", "29 08:00"],
  ])(
    "a day early it is asked for, a day late it is not, taken at %s",
    async (taken, next) => {
      const j = await start([onDays("WE", "08:00")], ["1 08:00"]);
      await j.take("page", taken, "8 08:00");
      await j.change("9 12:00", [fortnight("WE")]);
      await expectNext(j, "9 12:01", next);
    },
  );

  it.each(["8 07:58", "8 08:02"])(
    "asks for the date half a rhythm away, taken at %s",
    async (taken) => {
      const j = await start([onDays("WE", "08:00")], ["1 08:00"]);
      await j.take("page", taken, "8 08:00");
      await j.change("8 12:00", [fortnight("WE")]);
      await expectNext(j, "8 12:01", "15 08:00");
      await expectOpen(j, "15 08:05", "15 08:00");
    },
  );

  it("asks on the first date for an open dose, and only then", async () => {
    const j = await start([monday], []);
    await j.change("6 10:00", [onDays("TU", "08:00")]);
    await expectNext(j, "6 10:01", "7 08:00");
    expect(naming(await j.asked("6 10:02"), "6 08:00")).toEqual([]);
    await expectOpen(j, "7 08:05", "7 08:00");
    await j.take("page", "7 08:10", "6 08:00");
    await neverAskedAgain(j, "7 08:00", "7 08:10");
    await expectNext(j, "7 08:11", "14 08:00");
  });

  it("and for a skipped one", async () => {
    const j = await start([monday], []);
    await j.skip("6 08:05", "6 08:00");
    await j.change("6 10:00", [onDays("TU", "08:00")]);
    await expectOpen(j, "7 08:05", "7 08:00");
  });

  it("and for one taken and undone", async () => {
    const j = await start([monday], []);
    await j.take("page", "6 08:05", "6 08:00");
    await j.change("6 10:00", [onDays("TU", "08:00")]);
    await j.undo("6 11:00", "6 08:05");
    await expectNext(j, "6 11:01", "7 08:00");
    await expectOpen(j, "7 08:05", "7 08:00");
  });

  it("changed and changed back, the dose is taken on its day", async () => {
    const j = await start([monday], []);
    await j.take("page", "6 08:05", "6 08:00");
    await j.change("6 10:00", [onDays("TU", "08:00")]);
    await j.change("6 10:05", [monday]);
    await neverAskedAgain(j, "6 08:00", "6 10:06");
    await expectNext(j, "6 10:06", "13 08:00");
  });
});

describe("the open dose of a plan counted from the last one", () => {
  it.each([
    [["5 00:45"], "8 15:00", "8 01:45", "11 01:45"],
    [["5 00:45"], "9 14:40", "8 01:45", "12 01:45"],
    [["5 00:45"], "16 14:40", "8 01:45", "19 01:45"],
    // Never taken, it is open since the first day.
    [[], "9 14:40", "1 01:45", "12 01:45"],
  ])(
    "can be pinned after its time was changed: %j, taken at %s",
    async (takes, when, due, next) => {
      const j = await start([fromLast(3, "00:45")], takes);
      await j.change("8 14:40", [fromLast(3, "01:45")]);
      expect((await j.asked(when)).list).toBe(due);
      expect(await j.pin(when, due)).toEqual({
        stored: due,
        alreadyTaken: false,
      });
      const { list, reminders } = await j.asked(new Date(+at(when) + 60_000));
      expect([list, reminders]).toEqual([next, []]);
    },
  );
});
