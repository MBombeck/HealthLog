/**
 * Two plans counted from the last dose, or one beside a plan by the calendar.
 * A take of one plan moves the other's open dose for every reader. Tapped under
 * its name it is still that dose: it was answered with the other plan's take,
 * stored nowhere and gone from every surface.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clockOf,
  daily,
  fromLast,
  later,
  naming,
  neverAskedAgain,
  start,
  type Way,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: vi.fn(),
}));

const { queueMedicationIntakeSync } =
  await import("@/lib/notifications/medication-intake-sync");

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

describe("the second dose stays due after the first is taken", () => {
  const everywhere = [
    "list",
    "card",
    "today",
    "dashboard",
    "lockScreen",
    "reminders",
  ];
  const NAMED = [
    { how: "named", name: "1 08:00" },
    { how: "without a name", name: undefined },
  ];
  const cases = CASES.filter(({ way }) => way === "page").flatMap((c) =>
    NAMED.map((n) => ({ ...c, ...n })),
  );

  it.each(cases)(
    "every $early and $late days, $how",
    async ({ plans, name, early, late }) => {
      const j = await start(plans, []);
      // Today was open before the first dose.
      await j.asked("1 07:30");
      expect(await j.take("page", "1 08:02", name)).toEqual(stored("1 08:00"));

      const before = naming(await j.asked("1 08:30"), "1 09:00");
      expect(before).toEqual(
        expect.arrayContaining(["list", "card", "today", "dashboard"]),
      );
      for (const when of ["1 09:05", "1 09:50", "1 11:00"]) {
        const asked = await j.asked(when);
        expect(naming(asked, "1 09:00"), when).toEqual(
          expect.arrayContaining(everywhere),
        );
        expect(naming(asked, "1 08:00"), when).toEqual([]);
      }

      expect(await j.take("page", "1 11:01", "1 09:00")).toEqual(
        stored("1 09:00"),
      );
      await neverAskedAgain(j, "1 09:00", "1 11:01");
      await neverAskedAgain(j, "1 08:00", "1 11:01");
      const soonest = Math.min(early!, late!) + 1;
      expect((await j.asked(`${soonest} 07:50`)).list).toBe(
        `${soonest} ${early! <= late! ? "08:00" : "09:00"}`,
      );
      // Its own week: the first plan's doses in between do not move it.
      if (early! < late!) {
        for (let day = 1 + early!; day <= late!; day += early!) {
          await j.asked(`${day} 07:30`);
          await j.take("page", `${day} 08:01`, `${day} 08:00`);
        }
        const due = `${1 + late!} 09:00`;
        if ((late! / early!) % 1 === 0) {
          await j.take("page", `${1 + late!} 08:01`, `${1 + late!} 08:00`);
        }
        expect(naming(await j.asked(`${1 + late!} 09:05`), due)).toEqual(
          expect.arrayContaining(everywhere),
        );
      }
    },
  );

  it.each(["1 08:00", undefined])(
    "the first taken on the minute, named %s",
    async (name) => {
      const j = await start([fromLast(3, "08:00"), fromLast(7, "09:00")], []);
      await j.asked("1 07:30");
      expect(await j.take("page", "1 08:00", name)).toEqual(stored("1 08:00"));
      const asked = await j.asked("1 09:05");
      expect(naming(asked, "1 09:00")).toEqual(
        expect.arrayContaining(everywhere),
      );
      await neverAskedAgain(j, "1 08:00", "1 08:00");
    },
  );

  it("skipped, it leaves every surface", async () => {
    const j = await start([fromLast(3, "08:00"), fromLast(7, "09:00")], []);
    await j.asked("1 07:30");
    await j.take("page", "1 08:02", "1 08:00");
    await j.skip("1 09:10", "1 09:00");
    await neverAskedAgain(j, "1 09:00", "1 09:10");
    // Counted on from the skipped day, whatever the other plan did.
    for (const day of [4, 7]) {
      await j.take("page", `${day} 08:01`, `${day} 08:00`);
    }
    expect(naming(await j.asked("8 09:05"), "8 09:00")).toEqual(
      expect.arrayContaining(everywhere),
    );
  });

  it.each(["1 08:40", "1 09:10", "1 11:00"])(
    "assigned to it at %s, it is answered",
    async (when) => {
      const j = await start([fromLast(3, "08:00"), fromLast(7, "09:00")], []);
      await j.asked("1 07:30");
      await j.take("page", "1 08:02", "1 08:00");
      expect(await j.pin(when, "1 09:00")).toEqual(stored("1 09:00"));
      await neverAskedAgain(j, "1 09:00", when);
    },
  );

  it.each(["1 08:40", "1 09:10", "1 12:00"])(
    "a skip at %s that names no dose answers the one nearest to it",
    async (when) => {
      const j = await start([fromLast(3, "08:00"), fromLast(3, "09:00")], []);
      await j.asked("1 07:30");
      expect(await j.skip(when, when)).toBeDefined();
      const asked = await j.asked(later(when, 5));
      // One skip, one answer: the other dose keeps asking.
      expect(naming(asked, "1 09:00")).toEqual([]);
      expect(naming(asked, "1 08:00")).toEqual(
        expect.arrayContaining(everywhere),
      );
    },
  );

  it("the first dose skipped, the second is still due", async () => {
    const j = await start([fromLast(3, "08:00"), fromLast(7, "09:00")], []);
    await j.asked("1 07:30");
    await j.skip("1 08:02", "1 08:00");
    expect(naming(await j.asked("1 09:05"), "1 09:00")).toEqual(
      expect.arrayContaining(everywhere),
    );
    await neverAskedAgain(j, "1 08:00", "1 08:02");
  });

  it("the first dose is missed, the second is still due", async () => {
    const j = await start([fromLast(1, "08:00"), fromLast(7, "09:00")], []);
    await j.asked("1 07:30");
    expect(naming(await j.asked("1 14:00"), "1 09:00")).toEqual(
      expect.arrayContaining(everywhere),
    );
  });

  it("the next date days ahead is each plan's own", async () => {
    const j = await start([fromLast(5, "20:00"), fromLast(7, "09:00")], []);
    await j.take("page", "1 20:00", "1 20:00");
    await j.take("page", "2 09:00", "1 09:00");
    const asked = await j.asked("2 09:05");
    expect([asked.list, asked.card, asked.dashboard]).toEqual([
      "6 20:00",
      "6 20:00",
      "6 20:00",
    ]);
  });

  it("never answered, it is gone once it is missed", async () => {
    const j = await start([fromLast(3, "08:00"), fromLast(7, "09:00")], []);
    await j.asked("1 07:30");
    await j.take("page", "1 08:02", "1 08:00");
    expect(naming(await j.asked("2 09:00"), "1 09:00")).toContain("list");
    await neverAskedAgain(j, "1 09:00", "12 09:00");
  });

  it("a second plan with no take on record, weeks in", async () => {
    const j = await start([fromLast(3, "08:00"), fromLast(3, "09:00")], []);
    // A dose nobody answers is asked for until it is missed, five days on.
    for (const [day, asked] of [
      [1, 1],
      [4, 1],
      [7, 7],
      [10, 7],
      [13, 13],
      [16, 13],
    ]) {
      await j.asked(`${day} 07:30`);
      await j.take("page", `${day} 08:01`, `${day} 08:00`);
      const dose = `${asked} 09:00`;
      expect(naming(await j.asked(`${day} 09:05`), dose), `${day}`).toEqual(
        expect.arrayContaining(["list", "card", "dashboard", "reminders"]),
      );
    }
  });

  it("not offered again after the person travelled", async () => {
    const j = await start([fromLast(3, "08:00"), fromLast(7, "09:00")], []);
    await j.asked("1 07:30");
    await j.take("page", "1 08:02", "1 08:00");
    await j.take("page", "1 09:02", "1 09:00");
    // One hour on, the 08:00 row stands on the other plan's time.
    await j.travel("Europe/Helsinki");
    for (const when of ["1 10:30", "2 08:30", "2 12:00"]) {
      const asked = await j.asked(when);
      expect([asked.today, asked.lockScreen, asked.reminders]).toEqual([
        [],
        [],
        [],
      ]);
    }
  });
});

describe("Apple Health beside two plans counted from the last dose", () => {
  const plans = [fromLast(7, "08:00"), fromLast(7, "09:00")];
  const everywhere = ["list", "card", "today", "dashboard", "reminders"];

  it.each([
    [2, undefined],
    [10, undefined],
    [25, undefined],
    [10, "8 08:00"],
  ])(
    "the first dose once more, %i minutes later, planned %s",
    async (minutes, planned) => {
      const j = await start(plans, ["1 08:00", "1 09:00"]);
      await j.asked("8 07:30");
      await j.take("page", "8 08:02", "8 08:00");
      const copy = `8 08:${String(2 + minutes).padStart(2, "0")}`;
      await j.health("8 08:55", copy, planned);
      for (const when of ["8 09:05", "8 11:00"]) {
        const asked = await j.asked(when);
        expect(naming(asked, "8 09:00"), when).toEqual(
          expect.arrayContaining(everywhere),
        );
        expect(naming(asked, "8 08:00"), when).toEqual([]);
      }
      await j.take("page", "8 11:01", "8 09:00");
      await neverAskedAgain(j, "8 09:00", "8 11:01");
    },
  );

  it.each([undefined, "8 09:00"])(
    "the second dose, planned %s, is answered",
    async (planned) => {
      const j = await start(plans, ["1 08:00", "1 09:00"]);
      await j.asked("8 07:30");
      await j.take("page", "8 08:02", "8 08:00");
      expect(await j.health("8 09:10", "8 09:05", planned)).toMatchObject({
        stored: "8 09:00",
      });
      await neverAskedAgain(j, "8 09:00", "8 09:10");
    },
  );
});

describe("the confirmation to other devices names no open dose", () => {
  /** The slots named as answered since the last look. */
  const confirmed = () => {
    const calls = vi.mocked(queueMedicationIntakeSync).mock.calls;
    const slots = calls
      .flatMap(([{ recorded }]) => recorded ?? [])
      .flat()
      .map(({ slotInstant }) => clockOf(slotInstant));
    calls.length = 0;
    return slots;
  };

  it.each([
    ["one weekly", [fromLast(7, "09:00")]],
    ["a daily", [daily("09:00", "21:00")]],
    ["a daily beside a weekly", [daily("08:00"), fromLast(7, "09:00")]],
    ["two weekly", [fromLast(7, "08:00"), fromLast(7, "09:00")]],
  ])("a second take on the same day, %s", async (_name, plans) => {
    const j = await start(plans, []);
    confirmed();
    await j.asked("1 07:30");
    for (const [write, when] of [
      [() => j.take("page", "1 09:03", "1 09:00"), "1 09:04"],
      [() => j.take("batch", "1 09:30"), "1 09:31"],
      [() => j.extra("1 12:00"), "1 12:01"],
      [() => j.take("page", "1 15:00"), "1 15:01"],
      [() => j.take("batch", "1 18:00"), "1 18:01"],
      [() => j.skip("1 19:00", "1 19:00"), "1 19:01"],
    ] as const) {
      await write();
      const slots = confirmed();
      const asked = await j.asked(when);
      for (const slot of slots) {
        expect(naming(asked, slot), `${when} names ${slot}`).toEqual([]);
      }
    }
  });
});

describe("a corrected time keeps the dose the take answered", () => {
  const plans = [fromLast(3, "09:00"), fromLast(7, "10:00")];
  const open = ["list", "card", "today", "dashboard", "reminders"];

  it.each([
    { dose: "4 09:00", was: "4 09:05", is: "4 09:02", due: 4 },
    { dose: "4 09:00", was: "4 09:00", is: "4 09:02", due: 4 },
    { dose: "4 09:00", was: "4 09:05", is: "4 09:00", due: 4 },
    { dose: "4 09:00", was: "4 09:05", is: "4 10:01", due: 4 },
    { dose: "4 09:00", was: "4 09:05", is: "3 20:00", due: 4 },
    { dose: "4 09:00", was: "5 08:00", is: "4 09:10", due: 5 },
    { dose: "8 10:00", was: "8 10:05", is: "8 10:02", due: 8 },
    { dose: "8 10:00", was: "8 10:05", is: "8 09:01", due: 8 },
    { dose: "8 10:00", was: "8 10:05", is: "7 09:10", due: 8 },
    { dose: "8 10:00", was: "9 08:00", is: "8 10:30", due: 9 },
  ])("$dose, from $was to $is", async ({ dose, was, is, due }) => {
    const j = await start(plans, ["1 09:00", "1 10:00"]);
    if (dose.startsWith("8")) {
      await j.asked("4 08:30");
      await j.take("page", "4 09:01", "4 09:00");
      await j.asked("7 08:30");
      await j.take("page", "7 09:01", "7 09:00");
    }
    await j.asked(`${dose.split(" ")[0]} 08:30`);
    expect(await j.take("page", was, dose)).toEqual(stored(dose));
    expect(await j.correct(`${due} 12:00`, was, is)).toEqual(stored(dose));
    await neverAskedAgain(j, dose, `${due} 12:00`);
    // The other plan's last dose stays where it was.
    const rows = await getPrismaClient().medicationIntakeEvent.findMany({
      where: { takenAt: { not: null }, deletedAt: null },
    });
    expect(new Set(rows.map((r) => clockOf(r.scheduledFor))).size).toBe(
      rows.length,
    );
  });

  it.each([
    ["1 09:00", "1 09:05", "1 09:02", "1 10:00"],
    ["1 10:00", "1 10:05", "1 10:02", "1 09:00"],
    ["1 09:00", "1 09:00", "1 09:02", "1 10:00"],
    ["1 10:00", "1 10:05", "1 09:03", "1 09:00"],
  ])(
    "%s, from %s to %s, the open dose of the other plan stays",
    async (dose, was, is, other) => {
      const j = await start(plans, []);
      await j.asked("1 08:30");
      await j.take("page", was, dose);
      expect(await j.correct("1 10:20", was, is)).toEqual(stored(dose));
      const asked = await j.asked("1 10:30");
      expect(naming(asked, other)).toEqual(expect.arrayContaining(open));
      expect(naming(asked, dose)).toEqual([]);
    },
  );

  it("an extra dose stays an extra one", async () => {
    const j = await start(plans, []);
    await j.asked("1 08:30");
    await j.take("page", "1 09:02", "1 09:00");
    await j.extra("1 09:40");
    expect(await j.correct("1 10:20", "1 09:40", "1 09:58")).toEqual(
      stored("1 09:58"),
    );
    expect(naming(await j.asked("1 10:30"), "1 10:00")).toEqual(
      expect.arrayContaining(open),
    );
  });

  it("the row of the second dose marked as taken on Today", async () => {
    const j = await start(plans, []);
    await j.asked("1 08:30");
    await j.take("page", "1 09:02", "1 09:00");
    expect(await j.mark("1 10:04", "1 10:00")).toEqual(stored("1 10:00"));
    await neverAskedAgain(j, "1 10:00", "1 10:04");
    await neverAskedAgain(j, "1 09:00", "1 10:04");
  });
});

describe("a take hours after two open doses", () => {
  it.each(["page", "batch"] as Way[])(
    "answers one of them, %s",
    async (way) => {
      const j = await start([fromLast(3, "08:00"), fromLast(7, "09:00")], []);
      await j.asked("1 07:30");
      expect(await j.take(way, "1 13:00")).toEqual(stored("1 09:00"));
      expect(naming(await j.asked("1 13:05"), "1 08:00")).toEqual(
        expect.arrayContaining(["list", "card", "today", "dashboard"]),
      );
    },
  );
});

describe("a dose named too far ahead stays an extra one", () => {
  const ways = ["page", "batch"] as Way[];

  it.each(ways)("one daily plan, beyond six hours, %s", async (way) => {
    const j = await start([daily("20:00")], []);
    expect(await j.take(way, "1 13:30", "1 20:00")).toEqual(stored("1 13:30"));
    expect(await j.take(way, "2 14:30", "2 20:00")).toEqual(stored("2 20:00"));
  });

  it.each(ways)("one plan counted from the last dose, %s", async (way) => {
    const j = await start([fromLast(7, "09:00")], ["1 09:00"]);
    expect(await j.take(way, "5 10:00", "8 09:00")).toEqual(stored("5 10:00"));
  });

  it.each(ways)("two plans counted from the last dose, %s", async (way) => {
    const j = await start([fromLast(3, "08:00"), fromLast(7, "09:00")], []);
    await j.take(way, "1 08:00", "1 08:00");
    await j.take(way, "1 09:00", "1 09:00");
    expect(await j.take(way, "5 12:00", "8 09:00")).not.toMatchObject({
      stored: "8 09:00",
    });
  });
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
