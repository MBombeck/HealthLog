/**
 * A plan, or one of its times, taken off the medication while its dose is open.
 * Nobody is asked for that dose any more, it was not missed, and a take from a
 * reminder that still names it does not answer another dose: the evening tablet
 * would be forgotten.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import {
  daily,
  fromLast,
  naming,
  onDays,
  run,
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

const times = (...clocks: string[]) => clocks.flatMap((t) => run(t, 1, 7));

describe("a dose open when its plan is removed", () => {
  // 8 July 2026 is a Wednesday.
  const cases: [string, Plan[], Plan[], string[], string, string, string][] = [
    [
      "one of three times a day",
      [daily("08:00", "12:00", "20:00")],
      [daily("08:00", "20:00")],
      [...times("08:00", "12:00", "20:00"), "8 08:00"],
      "8 12:00",
      "8 12:20",
      "8 20:00",
    ],
    [
      "one of three daily plans",
      [daily("08:00"), daily("12:00"), daily("20:00")],
      [daily("08:00"), daily("20:00")],
      [...times("08:00", "12:00", "20:00"), "8 08:00"],
      "8 12:00",
      "8 12:20",
      "8 20:00",
    ],
    [
      "a weekly one beside a daily one",
      [daily("21:00"), onDays("WE", "13:00")],
      [daily("21:00")],
      [...times("21:00"), "1 13:00"],
      "8 13:00",
      "8 13:20",
      "8 21:00",
    ],
    [
      "one counted from the last dose beside a daily one",
      [daily("21:00"), fromLast(3, "13:00")],
      [daily("21:00")],
      [...times("21:00"), "1 13:00", "4 13:00"],
      "7 13:00",
      "8 20:57",
      "8 21:00",
    ],
    [
      "one of two counted from the last dose",
      [fromLast(7, "20:00"), fromLast(7, "13:00")],
      [fromLast(7, "20:00")],
      ["1 20:00", "1 13:00"],
      "8 13:00",
      "8 13:20",
      "8 20:00",
    ],
  ];
  it.each(cases)(
    "is asked for nowhere: %s",
    async (_what, before, after, taken, open, changed, next) => {
      const j = await start(before, taken);
      expect(naming(await j.asked(changed), open)).toContain("list");
      await j.change(changed, after);
      const day = Number(changed.split(" ")[0]);
      for (const now of [
        `${day} 20:58`,
        `${day + 1} 01:00`,
        `${day + 1} 23:30`,
      ]) {
        expect(naming(await j.asked(now), open), now).toEqual([]);
      }
      expect((await j.asked(`${day} 21:05`)).list).toBe(next);
      // Not missed either, also when the time for it would be over.
      const { rows } = await j.history(`${day + 9} 10:00`);
      expect(JSON.stringify(rows)).not.toContain(
        new Date(`2026-07-0${open.replace(" ", "T")}:00+02:00`).toISOString(),
      );
    },
  );

  it("is still asked for, at the new time, when its plan only moved", async () => {
    const j = await start(
      [daily("08:00", "12:00")],
      [...times("08:00", "12:00"), "8 08:00"],
    );
    await j.change("8 12:20", [daily("08:00", "14:00")]);
    expect((await j.asked("8 12:30")).list).toBe("8 14:00");
  });

  it("keeps a dose missed before as missed", async () => {
    const j = await start(
      [daily("08:00", "12:00")],
      [...times("08:00"), ...run("12:00", 1, 6)],
    );
    await j.change("8 07:00", [daily("08:00")]);
    const { rows } = await j.history("8 07:10");
    expect(JSON.stringify(rows)).toContain("2026-07-07T10:00:00.000Z");
  });
});

describe("a take from a reminder of a removed dose", () => {
  const split = [daily("08:00"), daily("12:00"), daily("20:00")];
  for (const [what, before, after] of [
    ["one plan", [daily("08:00", "12:00", "20:00")], [daily("08:00", "20:00")]],
    ["three plans", split, [split[0]!, split[2]!]],
  ] as const) {
    // Removed before the dose was due, and while it was open.
    for (const changed of ["8 11:00", "8 12:05"]) {
      for (const tapped of ["8 12:10", "8 15:00"]) {
        for (const way of ["page", "batch"] as const) {
          it(`leaves the evening open: ${what}, changed ${changed}, tapped ${tapped}, ${way}`, async () => {
            const j = await start(
              [...before],
              [...times("08:00", "12:00", "20:00"), "8 08:00"],
            );
            await j.change(changed, [...after]);
            const { stored, alreadyTaken } = await j.take(
              way,
              tapped,
              "8 12:00",
            );
            expect(alreadyTaken).toBe(false);
            expect([tapped, "8 12:00"]).toContain(stored);
            const evening = await j.asked("8 20:05");
            expect(evening.list).toBe("8 20:00");
            expect(evening.reminders).toContain("8 20:00");
          });
        }
      }
    }
  }

  it("leaves the evening open after a skip", async () => {
    const j = await start(
      [daily("08:00", "12:00", "20:00")],
      [...times("08:00", "12:00", "20:00"), "8 08:00"],
    );
    await j.change("8 11:00", [daily("08:00", "20:00")]);
    await j.skip("8 15:00", "8 12:00");
    expect((await j.asked("8 20:05")).list).toBe("8 20:00");
  });

  it("is an extra dose a day later, in the window of the evening one", async () => {
    const j = await start(
      [daily("21:00"), fromLast(3, "13:00")],
      [...times("21:00"), "1 13:00", "4 13:00"],
    );
    await j.change("7 22:57", [daily("21:00")]);
    const { stored } = await j.take("page", "8 21:40", "7 13:00");
    expect(stored).toBe("8 21:40");
    expect((await j.asked("8 21:45")).list).toBe("8 21:00");
  });

  it("answers the dose its own was moved to", async () => {
    const j = await start([daily("12:00")], times("12:00"));
    await j.change("8 11:00", [daily("13:00")]);
    const { stored } = await j.take("page", "8 12:30", "8 12:00");
    expect(stored).toBe("8 13:00");
  });
});
