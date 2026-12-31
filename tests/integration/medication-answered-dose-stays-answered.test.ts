/**
 * A recorded dose is asked for on no surface, also beside a second plan.
 *
 * A plan counted from the last dose has a slot at every take. Beside a daily
 * plan that slot took the tablet recorded for the daily slot, and the daily
 * slot stayed open: 21:00 taken at 22:30 was due again on the list, the card
 * and the dashboard. Every case records its dose through the real route and
 * asks every surface that offers doses, several times over the next hours.
 *
 * The other direction holds as well: a dose nobody recorded stays on offer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  daily,
  fromLast,
  naming,
  neverAskedAgain,
  onDays,
  run,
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

const WAYS: Way[] = ["page", "batch"];

const evenings = run("21:00", 1, 6);
const beside: Array<[string, Plan[], string[]]> = [
  [
    "a weekly plan from the last dose",
    [daily("21:00"), fromLast(7, "09:00")],
    ["1 09:00", ...evenings],
  ],
  [
    "a plan every three days from the last dose",
    [daily("21:00"), fromLast(3, "09:00")],
    ["1 09:00", ...evenings],
  ],
  [
    "a second daily plan",
    [daily("21:00"), daily("10:15")],
    [...run("10:15", 1, 7), ...evenings],
  ],
  ["no other plan", [daily("21:00")], evenings],
];
const TIMES: Array<[string, string]> = [
  ["early", "7 20:10"],
  ["on the minute", "7 21:00"],
  ["late", "7 22:30"],
  ["after midnight", "8 00:20"],
];

describe.each(beside)("daily 21:00 beside %s", (_, plans, before) => {
  for (const [time, when] of TIMES) {
    for (const way of WAYS) {
      for (const named of ["7 21:00", undefined]) {
        it(`taken ${time}, ${way}, ${named ? "named" : "no name"}`, async () => {
          const j = await start(plans, before);
          expect(await j.take(way, when, named)).toEqual({
            stored: "7 21:00",
            alreadyTaken: false,
          });
          await neverAskedAgain(j, "7 21:00", when);
        });
      }
    }
  }

  it("skipped", async () => {
    const j = await start(plans, before);
    await j.skip("7 21:20", "7 21:00");
    await neverAskedAgain(j, "7 21:00", "7 21:20");
  });

  it("asked for while nobody recorded it", async () => {
    const j = await start(plans, before);
    expect(naming(await j.asked("7 21:20"), "7 21:00")).toEqual(
      expect.arrayContaining(["list", "card", "today", "slots"]),
    );
  });
});

describe("one plan that is not daily", () => {
  it.each<[string, Plan, string]>([
    ["weekly on Wednesdays", onDays("WE", "09:00"), "8 09:00"],
    ["weekly from the last dose", fromLast(7, "09:00"), "8 09:00"],
    ["every three days from the last dose", fromLast(3, "09:00"), "4 09:00"],
  ])("%s, taken late", async (_, plan, dose) => {
    const j = await start([plan], ["1 09:00"]);
    const late = dose.replace("09:00", "15:00");
    expect(naming(await j.asked(late), dose)).toContain("list");
    expect((await j.take("page", late, dose)).alreadyTaken).toBe(false);
    await neverAskedAgain(j, dose, late);
  });
});

describe("the dose of the other plan stays on offer", () => {
  const morning = [daily("08:00"), fromLast(7, "09:00")];
  const open = ["list", "card", "today", "slots"];

  it.each(WAYS)("weekly dose named and taken, %s", async (way) => {
    const j = await start(morning, ["1 09:00"]);
    const { alreadyTaken } = await j.take(way, "8 09:20", "8 09:00");
    expect(alreadyTaken).toBe(false);
    const asked = await j.asked("8 09:25");
    expect(naming(asked, "8 08:00")).toEqual(expect.arrayContaining(open));
    expect(naming(asked, "8 09:00")).toEqual([]);
  });

  it("weekly dose skipped", async () => {
    const j = await start(morning, ["1 09:00"]);
    await j.skip("8 09:20", "8 09:00");
    const asked = await j.asked("8 09:25");
    expect(naming(asked, "8 08:00")).toEqual(expect.arrayContaining(open));
  });

  it("an extra dose", async () => {
    const j = await start(morning, ["1 09:00", ...run("08:00", 2, 4)]);
    await j.extra("5 09:20");
    const asked = await j.asked("5 09:25");
    expect(naming(asked, "5 08:00")).toEqual(expect.arrayContaining(open));
  });

  it("the later dose of the day", async () => {
    const j = await start([daily("21:00"), fromLast(7, "09:00")], ["1 09:00"]);
    await j.take("page", "8 09:20", "8 09:00");
    const asked = await j.asked("8 21:20");
    expect(naming(asked, "8 21:00")).toEqual(expect.arrayContaining(open));
  });

  it("the second daily plan", async () => {
    const j = await start([daily("07:00"), daily("10:15")], []);
    await j.take("page", "1 07:10", "1 07:00");
    const asked = await j.asked("1 10:20");
    expect(naming(asked, "1 07:00")).toEqual([]);
    expect(naming(asked, "1 10:15")).toEqual(expect.arrayContaining(open));
  });
});

describe("a take assigned to a dose hours before its window", () => {
  it.each([
    ["every 14 days", 14, "21:00", "2 04:32", "2 08:00"],
    ["every two days", 2, "09:00", "1 23:40", "2 08:00"],
  ])("beside a plan %s", async (_, every, time, when, dose) => {
    const j = await start([daily("08:00", "20:00"), fromLast(every, time)], []);
    expect((await j.pin(when, dose)).stored).toBe(dose);
    await neverAskedAgain(j, dose, when);
    expect((await j.asked("2 09:30")).list).not.toBe(dose);
    expect(naming(await j.asked("2 20:20"), "2 20:00")).toContain("list");
  });
});

describe("two plans counted from the last dose", () => {
  const zones = [
    "Europe/Berlin",
    "Europe/London",
    "Europe/Athens",
    "America/New_York",
  ];
  it.each(zones)("both taken, then read in %s", async (zone) => {
    const j = await start([fromLast(3, "08:00"), fromLast(7, "09:00")], []);
    await j.take("page", "1 08:03", "1 08:00");
    await j.take("page", "1 09:03", "1 09:00");
    await j.travel(zone);
    for (const when of ["1 12:00", "1 18:00", "2 10:30", "2 14:00"]) {
      const { list, reminders } = await j.asked(when);
      expect(Number(list.split(" ")[0])).toBeGreaterThan(2);
      expect(reminders).toEqual([]);
    }
  });

  it.each(WAYS)("one of them taken at 09:20, %s", async (way) => {
    const j = await start([fromLast(2, "09:00"), fromLast(7, "10:15")], []);
    expect((await j.take(way, "1 09:20", "1 09:00")).alreadyTaken).toBe(false);
    await neverAskedAgain(j, "1 09:00", "1 09:20");
  });
});
