/**
 * A take the server accepts is stored, unless it is on record already.
 *
 * Beside a second plan a take was answered "already taken" for a dose it was
 * not: the slot another plan has at yesterday's take, or the morning dose of
 * a plan three hours apart. Nothing was written, the dose stayed open and the
 * reminders went on. `take-among-plans.ts` holds the rule.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  at,
  clockOf,
  daily,
  fromLast,
  later,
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

describe("a take is stored unless it is on record", () => {
  const twoDaily = [daily("07:00"), daily("10:15")];
  const stored = (slot: string) => ({ stored: slot, alreadyTaken: false });
  const repeat = { stored: null, alreadyTaken: true };

  it.each(WAYS)("beside a plan with a slot at every take, %s", async (way) => {
    const days = run("08:00", 1, 8);
    const j = await start(
      [daily("08:00"), fromLast(7, "13:00")],
      ["1 13:00", ...days],
    );
    expect(await j.take(way, "9 09:35")).toEqual(stored("9 08:00"));
    // An hour later no other dose is open: the same one again.
    expect(await j.take(way, "9 10:30")).toEqual(repeat);
    // Three hours later it is an extra dose.
    expect(await j.take(way, "9 12:40")).toEqual(stored("9 12:40"));
  });

  it.each(WAYS)("a tablet tapped after the injection, %s", async (way) => {
    // The injection every three days at 14:00, the tablet on Wednesdays.
    const before = ["1 13:00", "2 14:00", "5 14:00"];
    const plans = [fromLast(3, "14:00"), onDays("WE", "13:00")];
    for (const [injection, taps] of [
      ["8 14:07", ["8 15:07", "8 16:07", "8 16:30"]],
      ["8 15:30", ["8 15:36", "8 16:30", "8 17:30"]],
      ["8 13:00", ["8 13:06", "8 14:30"]],
    ] as const) {
      for (const tap of taps) {
        await truncateAllTables(getPrismaClient());
        const j = await start(plans, before);
        await j.take("page", injection, "8 14:00");
        expect(await j.take(way, tap)).toEqual(stored("8 13:00"));
        // Both are on record now: a further tap is one of them again.
        const again = clockOf(later(tap, 6));
        expect(await j.take(way, again)).toEqual(repeat);
      }
      // Pinned to its dose, the injection leaves the tablet as open.
      if (injection !== "8 13:00") {
        await truncateAllTables(getPrismaClient());
        const j = await start(plans, before);
        await j.pin(injection, "8 14:00");
        expect(await j.take(way, taps[1])).toEqual(stored("8 13:00"));
      }
    }
    // Nearer to the injection it is an extra dose, and the tablet stays open.
    await truncateAllTables(getPrismaClient());
    const j = await start(plans, before);
    await j.take("page", "8 14:07", "8 14:00");
    expect(await j.take(way, "8 14:30")).toEqual(stored("8 14:30"));
  });

  it.each(WAYS)("no name, the later dose is still far, %s", async (way) => {
    const j = await start(twoDaily, ["1 07:00"]);
    expect(await j.take(way, "1 07:40")).toEqual(repeat);
  });

  it.each(WAYS)("no name, nearer to the dose taken, %s", async (way) => {
    const j = await start(twoDaily, ["1 07:00"]);
    // An extra dose: 10:15 keeps asking.
    expect(await j.take(way, "1 08:30")).toEqual(stored("1 08:30"));
    expect(naming(await j.asked("1 10:20"), "1 10:15")).toEqual(
      expect.arrayContaining(["list", "card", "today", "slots"]),
    );
    expect((await j.asked("1 12:00")).reminders).toContain("1 10:15");
  });

  it.each(WAYS)(
    "no name, within the hour of the open dose, %s",
    async (way) => {
      const j = await start(
        [daily("08:00"), fromLast(7, "09:00")],
        ["1 09:00"],
      );
      await j.take(way, "8 08:02", "8 08:00");
      // The tablet of 08:00 is nearer, but it is taken; the injection is not.
      expect(await j.take(way, "8 08:20")).toEqual(stored("8 09:00"));
      await neverAskedAgain(j, "8 09:00", "8 08:20");
      expect(await j.take(way, "8 08:24")).toEqual(repeat);
    },
  );

  it.each(WAYS)(
    "no name, within the hour, but an open dose is nearer, %s",
    async (way) => {
      const j = await start(
        [daily("08:00"), fromLast(7, "09:00")],
        ["1 09:00", "7 08:00"],
      );
      expect(await j.take(way, "8 08:20")).toEqual(stored("8 08:00"));
    },
  );

  it.each(WAYS)("no name, nearer to the open dose, %s", async (way) => {
    const j = await start(twoDaily, ["1 07:00"]);
    expect(await j.take(way, "1 08:50")).toEqual(stored("1 10:15"));
    await neverAskedAgain(j, "1 10:15", "1 08:50");
  });

  it.each(WAYS)("no name, five minutes with a dose near, %s", async (way) => {
    const j = await start(twoDaily, []);
    await j.take(way, "1 08:50", "1 07:00");
    expect(await j.take(way, "1 08:54")).toEqual(repeat);
    expect(await j.take(way, "1 08:56")).toEqual(stored("1 10:15"));
  });

  it.each(WAYS)(
    "the later dose is named ahead of its window, %s",
    async (way) => {
      const j = await start(twoDaily, ["1 07:00"]);
      expect(await j.take(way, "1 07:03", "1 10:15")).toEqual(
        stored("1 10:15"),
      );
      await neverAskedAgain(j, "1 10:15", "1 07:03");
      // The other phone still offers it.
      expect(await j.take(way, "1 07:30", "1 10:15")).toEqual(repeat);
    },
  );

  it.each(WAYS)(
    "the evening before a dose counted from the last, %s",
    async (way) => {
      const j = await start(
        [daily("21:00"), fromLast(3, "09:00")],
        ["1 09:00", "1 21:00"],
      );
      expect(await j.take(way, "1 22:30")).toEqual(repeat);
      expect(await j.take(way, "1 23:30")).toEqual(stored("1 23:30"));
    },
  );

  it.each(WAYS)("one plan, the evening dose named early, %s", async (way) => {
    const j = await start([daily("08:00", "20:00")], ["1 08:00"]);
    expect(await j.take(way, "1 15:17", "1 20:00")).toEqual(stored("1 20:00"));
    await neverAskedAgain(j, "1 20:00", "1 15:17");
  });

  it.each(WAYS)("one plan, the dose before it stays open, %s", async (way) => {
    const j = await start([daily("08:00", "13:00")], []);
    expect(await j.take(way, "1 08:10", "1 13:00")).toEqual(stored("1 13:00"));
    const asked = await j.asked("1 08:20");
    expect(naming(asked, "1 08:00")).toEqual(
      expect.arrayContaining(["list", "card", "today", "slots", "reminders"]),
    );
  });

  it.each(WAYS)("one plan, a named dose out of reach, %s", async (way) => {
    const j = await start([daily("08:00", "20:00")], ["1 08:00"]);
    // The morning dose holds a take; the name says it is not that one.
    expect(await j.take(way, "1 10:00", "1 20:00")).toEqual(stored("1 10:00"));
    expect((await j.asked("1 20:10")).list).toBe("1 20:00");
  });

  it.each(WAYS)("one plan, no name: as before, %s", async (way) => {
    const j = await start([daily("08:00", "20:00")], ["1 08:00"]);
    expect(await j.take(way, "1 10:30")).toEqual(repeat);
  });

  it.each(WAYS)(
    "daily beside an as-needed plan: every further dose is one taken when needed, %s",
    async (way) => {
      const alone = await start([daily("08:00")], ["1 08:00"]);
      expect(await alone.take(way, "1 08:20")).toEqual(repeat);
      expect(await alone.take(way, "1 10:30")).toEqual(repeat);

      await truncateAllTables(getPrismaClient());
      const beside = await start(
        [daily("08:00"), { times: ["08:00"], asNeeded: true as const }],
        ["1 08:00"],
      );
      for (const at of ["1 08:20", "1 10:30", "1 14:00"]) {
        expect(await beside.take(way, at)).toEqual(stored(at));
      }
    },
  );

  /** A small generator, so a failing journey can be played again. */
  function dice(seed: number) {
    let state = seed * 2_654_435_761;
    const next = () => {
      state = (Math.imul(state ^ (state >>> 15), 2_246_822_519) + 1) >>> 0;
      return ((state ^ (state >>> 13)) >>> 0) / 2 ** 32;
    };
    return <T>(from: readonly T[]): T =>
      from[Math.floor(next() * from.length)]!;
  }

  it.each(Array.from({ length: 40 }, (_, i) => i + 1))(
    "random plans, journey %i",
    async (seed) => {
      const pick = dice(seed);
      const clock = ["07:00", "08:00", "10:15", "13:00", "18:30", "21:00"];
      const plan = () =>
        pick([
          daily(pick(clock)),
          daily(pick(clock)),
          fromLast(pick([2, 3, 7]), pick(clock)),
          onDays(pick(["WE", "TH,SA", "FR"]), pick(clock)),
        ]);
      const plans = [plan(), plan(), ...pick([[], [plan()]])];
      const j = await start(plans, []);
      const kept: Array<{ at: number; slot: string }> = [];
      let now = at("1 06:30");
      const story = [JSON.stringify(plans)];
      for (let step = 0; step < 12; step += 1) {
        now = new Date(+now + pick([3, 20, 50, 95, 190, 400, 700]) * 60_000);
        const when = clockOf(now);
        const offered = (await j.asked(now)).list;
        const near = +at(offered === "none" ? when : offered) - +now;
        const named =
          offered !== "none" && near <= 6 * 3_600_000 && pick([true, false])
            ? offered
            : undefined;
        const way = pick(WAYS);
        const result = await j.take(way, when, named);
        story.push(`${way} ${when} ${named ?? "-"} ${JSON.stringify(result)}`);
        if (result.stored !== null) {
          expect(result.alreadyTaken, story.join("\n")).toBe(false);
          kept.push({ at: +now, slot: result.stored });
          continue;
        }
        // Dropped: said so, and the same take is on record.
        expect(result.alreadyTaken, story.join("\n")).toBe(true);
        const proven = named
          ? kept.some((take) => take.slot === named)
          : kept.some((take) => +now - take.at <= 2 * 3_600_000);
        expect(proven, story.join("\n")).toBe(true);
      }
    },
  );
});
