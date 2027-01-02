/**
 * After a change of its rhythm a plan has one open dose, under one date. The
 * list named the 2nd, the card the 3rd, both were reminded, and a tap on each
 * stored two tablets for one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { reminderPhaseAt } from "@/lib/jobs/reminder-phases";
import { DEFAULT_PHASE_CONFIG } from "@/lib/medications/reminder-phase-config";
import {
  loadReminderSlots,
  reminderSlotKey,
} from "@/lib/medications/scheduling/reminder-slots";

import { callRoute } from "../kit/call-route";
import {
  at,
  clockOf,
  daily,
  fromLast,
  later,
  onDays,
  start,
  type Journey,
  type Plan,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const NINE = "09:00";
const WEEKDAYS = "MO,TU,WE,TH,FR";

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
});
afterEach(() => vi.useRealTimers());

/** The doses a reminder goes out for at `when`. */
async function remindedFor(j: Journey, when: string): Promise<string[]> {
  const now = at(when);
  vi.setSystemTime(now);
  const medication = await prisma.medication.findUniqueOrThrow({
    where: { id: j.medicationId },
    include: { schedules: true, scheduleRevisions: true, pauseEras: true },
  });
  const slots = await loadReminderSlots(
    prisma,
    medication,
    "Europe/Berlin",
    now,
  );
  return slots.remindable
    .filter(
      (slot) =>
        slot.owed &&
        !slots.answered.has(reminderSlotKey(slot)) &&
        reminderPhaseAt(slot, DEFAULT_PHASE_CONFIG, now) !== null,
    )
    .map((slot) => clockOf(slot.slotInstant));
}

/** Plan before, plan after, when it was changed, and the dose open since. */
const CHANGES: Array<[string, Plan, string, Plan, string]> = [
  ["1 to 2", fromLast(1, NINE), "2 12:00", fromLast(2, NINE), "2 09:00"],
  ["1 to 3", fromLast(1, NINE), "2 12:00", fromLast(3, NINE), "2 09:00"],
  ["1 to 7", fromLast(1, NINE), "2 12:00", fromLast(7, NINE), "2 09:00"],
  ["2 to 7", fromLast(2, NINE), "3 12:00", fromLast(7, NINE), "3 09:00"],
  ["2 to 1", fromLast(2, NINE), "3 12:00", fromLast(1, NINE), "3 09:00"],
  // None is due from before a change of fixed days: the list goes on with the
  // new plan's own, and nothing else may ask for the old one.
  ["daily to 2", daily(NINE), "2 12:00", fromLast(2, NINE), "3 09:00"],
  ["daily to 3", daily(NINE), "2 12:00", fromLast(3, NINE), "4 09:00"],
  ["daily to 7", daily(NINE), "2 12:00", fromLast(7, NINE), "8 09:00"],
  [
    "daily to 2 in the evening",
    daily(NINE),
    "2 12:00",
    fromLast(2, "20:00"),
    "3 20:00",
  ],
  [
    "weekdays to 3",
    onDays(WEEKDAYS, NINE),
    "2 12:00",
    fromLast(3, NINE),
    "4 09:00",
  ],
];

it.each(CHANGES)(
  "every surface asks for one date, %s",
  async (_, before, when, after, open) => {
    const j = await start([before], ["1 09:00"]);
    await j.change(when, [after]);
    const changed = Number(when.split(" ")[0]);
    for (let day = changed + 1; day <= changed + 9; day++) {
      const now = `${day} 20:10`;
      const { list, card, cardBehind, dashboard, ...asked } =
        await j.asked(now);
      expect([now, list, card, dashboard]).toEqual([now, open, open, open]);
      const past = [cardBehind, ...asked.today, ...asked.slots]
        .concat(asked.lockScreen, await remindedFor(j, now))
        .filter((dose) => dose !== "none" && at(dose) <= at(now));
      expect([now, ...new Set(past)].slice(1)).toEqual(
        past.length > 0 ? [open] : [],
      );
    }
  },
);

it.each([
  ["2 to fixed weekdays", onDays(WEEKDAYS, NINE)],
  ["2 to daily", daily(NINE)],
])("%s: one date a day", async (_, after) => {
  const j = await start([fromLast(2, NINE)], ["1 09:00"]);
  await j.change("3 12:00", [after]);
  for (let day = 4; day <= 10; day++) {
    const { list, card, today, lockScreen } = await j.asked(`${day} 12:10`);
    expect(card).toBe(list);
    const reminded = await remindedFor(j, `${day} 12:10`);
    for (const dose of [...today, ...lockScreen, ...reminded]) {
      expect([day, dose]).toEqual([day, list]);
    }
  }
});

it("keeps one date beside another plan", async () => {
  const beside = daily("22:00");
  const j = await start([fromLast(1, NINE), beside], ["1 09:00", "1 22:00"]);
  await j.change("2 12:00", [fromLast(2, NINE), beside]);
  for (const day of [3, 4, 5, 6, 7]) {
    const { list, card, cardBehind, reminders, ...rest } = await j.asked(
      `${day} 12:10`,
    );
    const asked = [list, card, cardBehind, ...reminders]
      .concat(rest.today, rest.slots, rest.lockScreen)
      .filter((dose) => dose.endsWith(NINE) && at(dose) <= at(`${day} 12:10`));
    expect([day, ...new Set(asked)]).toEqual([day, "2 09:00"]);
  }
});

describe("a tap under each date is one dose", () => {
  const CASES: Array<[number, string, string]> = [
    [2, "3 09:00", "4 10:00"],
    [2, "3 09:00", "5 10:00"],
    [3, "4 09:00", "4 10:00"],
    [3, "4 09:00", "5 10:00"],
    [7, "8 09:00", "8 10:00"],
    [7, "8 09:00", "9 10:00"],
  ];
  const answers = (j: Journey) =>
    prisma.medicationIntakeEvent
      .findMany({
        where: {
          medicationId: j.medicationId,
          deletedAt: null,
          updatedAt: { gt: at("2 00:00") },
          OR: [{ takenAt: { gt: at("2 00:00") } }, { skipped: true }],
        },
      })
      .then((rows) => rows.map((row) => clockOf(row.scheduledFor)));

  describe.each(CASES)(
    "every %i days, named %s at %s",
    (every, other, when) => {
      const begin = async () => {
        await truncateAllTables(prisma);
        const j = await start([fromLast(1, NINE)], ["1 09:00"]);
        await j.change("2 12:00", [fromLast(every, NINE)]);
        return j;
      };

      it.each(["page", "batch"] as const)("taken, %s", async (way) => {
        for (const names of [
          [other, "2 09:00"],
          ["2 09:00", other],
          [other, other],
        ]) {
          for (const minutes of [1, 125, 720]) {
            const j = await begin();
            const second = clockOf(later(when, minutes));
            expect(await j.take(way, when, names[0])).toEqual({
              stored: "2 09:00",
              alreadyTaken: false,
            });
            expect([
              minutes,
              (await j.take(way, second, names[1])).alreadyTaken,
            ]).toEqual([minutes, true]);
            expect(await answers(j)).toEqual(["2 09:00"]);
          }
        }
      });

      it.each([1, 125])("skipped under each, %i minutes apart", async (min) => {
        for (const names of [
          [other, "2 09:00"],
          ["2 09:00", other],
        ]) {
          const j = await begin();
          await j.skip(when, names[0]!);
          expect(await answers(j)).toEqual(["2 09:00"]);
          await j.skip(clockOf(later(when, min)), names[1]!);
          expect([names[0], ...(await answers(j))]).toEqual([
            names[0],
            "2 09:00",
          ]);
          const { list } = await j.asked(clockOf(later(when, min + 5)));
          expect(["2 09:00", other]).not.toContain(list);
        }
      });
    },
  );
});

describe("the old time names the dose whose time was changed", () => {
  const MOVES: Array<[string, string, string, string]> = [
    // was, is, changed, first tap
    ["20:00", "19:00", "22:00", "22:05"],
    ["09:00", "12:00", "22:00", "22:05"],
    ["09:00", "18:00", "22:00", "22:05"],
    ["09:00", "18:00", "09:30", "15:00"],
    ["20:00", "08:00", "20:30", "20:35"],
  ];
  const RHYTHMS = [1, 2, 3, 7];

  it.each(MOVES)("%s to %s at %s", async (was, is, changed, first) => {
    for (const every of RHYTHMS) {
      const day = 1 + every;
      for (const names of [
        [was, is],
        [is, was],
        [was, was],
      ]) {
        for (const [minutes, way] of [
          [1, "page"],
          [30, "batch"],
          [119, "page"],
        ] as const) {
          await truncateAllTables(prisma);
          const j = await start([fromLast(every, was)], [`1 ${was}`]);
          await j.change(`${day} ${changed}`, [fromLast(every, is)]);
          const second = clockOf(later(`${day} ${first}`, minutes));
          const taken = [
            await j.take(way, `${day} ${first}`, `${day} ${names[0]}`),
            await j.take(way, second, `${day} ${names[1]}`),
          ];
          expect([every, names, minutes, ...taken]).toEqual([
            every,
            names,
            minutes,
            { stored: `${day} ${is}`, alreadyTaken: false },
            { stored: null, alreadyTaken: true },
          ]);
        }
      }
    }
  });

  it("skipped under either", async () => {
    for (const names of [
      ["20:00", "19:00"],
      ["19:00", "20:00"],
    ]) {
      await truncateAllTables(prisma);
      const j = await start([fromLast(2, "20:00")], ["1 20:00"]);
      await j.change("3 22:00", [fromLast(2, "19:00")]);
      await j.skip("3 22:05", `3 ${names[0]}`);
      await j.skip("3 22:30", `3 ${names[1]}`);
      const rows = await prisma.medicationIntakeEvent.findMany({
        where: { medicationId: j.medicationId, deletedAt: null, skipped: true },
      });
      expect(rows.map((row) => clockOf(row.scheduledFor))).toEqual(["3 19:00"]);
      expect((await j.asked("3 22:40")).list).toBe("5 19:00");
    }
  });
});

describe("the old time reaches only the dose open at the change", () => {
  const stored = (j: Journey) =>
    prisma.medicationIntakeEvent
      .findMany({
        where: { medicationId: j.medicationId, deletedAt: null },
        orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
      })
      .then((rows) =>
        rows
          .filter((row) => row.takenAt || row.skipped)
          .map((row) => clockOf(row.scheduledFor)),
      );
  /** A take of `taken` under the name `named`, entered at `when`. */
  const enter = async (
    j: Journey,
    when: string,
    taken: string,
    named: string,
    way: "page" | "batch",
  ) => {
    vi.setSystemTime(at(when));
    const body = {
      takenAt: at(taken).toISOString(),
      scheduledFor: at(named).toISOString(),
      skipped: false,
    };
    const res =
      way === "page"
        ? await callRoute(intakePOST, {
            method: "POST",
            route: "/api/medications/{id}/intake",
            params: { id: j.medicationId },
            auth: j.auth,
            body,
          })
        : await callRoute(bulkPOST, {
            method: "POST",
            route: "/api/medications/intake/bulk",
            auth: j.auth,
            body: {
              entries: [
                {
                  ...body,
                  medicationId: j.medicationId,
                  idempotencyKey: `late-${taken}-${named}`,
                },
              ],
            },
          });
    expect(res.status).toBeLessThan(300);
  };
  const WAYS = ["page", "batch"] as const;

  it.each(WAYS)(
    "an earlier one entered late keeps its own, %s",
    async (way) => {
      for (const is of ["19:00", "12:00", "21:00"]) {
        for (const taken of ["3 20:00", "3 20:10", "3 21:30"]) {
          await truncateAllTables(prisma);
          const j = await start(
            [fromLast(1, "20:00")],
            ["1 20:00", "2 20:00", "4 20:00"],
          );
          await j.change("5 22:00", [fromLast(1, is)]);
          await enter(j, "5 22:10", taken, "3 20:00", way);
          // Off its minute a take of a date the plan went past stands alone.
          expect([is, ...(await stored(j))]).toEqual([
            is,
            "1 20:00",
            "2 20:00",
            taken,
            "4 20:00",
          ]);
          expect((await j.asked("5 22:20")).list).toBe(`5 ${is}`);
        }
      }
    },
  );

  it("an earlier one skipped late keeps its own", async () => {
    const j = await start(
      [fromLast(1, "20:00")],
      ["1 20:00", "2 20:00", "4 20:00"],
    );
    await j.change("5 22:00", [fromLast(1, "19:00")]);
    await j.skip("5 22:10", "3 20:00");
    expect(await stored(j)).toEqual([
      "1 20:00",
      "2 20:00",
      "3 20:00",
      "4 20:00",
    ]);
    expect((await j.asked("5 22:20")).list).toBe("5 19:00");
  });

  it.each(WAYS)("a dose of before sent again is the same, %s", async (way) => {
    const j = await start([fromLast(1, "20:00")], ["1 20:00", "2 20:00"]);
    await j.change("3 22:00", [fromLast(1, "19:00")]);
    await enter(j, "3 22:10", "2 20:30", "2 20:00", way);
    expect(await stored(j)).toEqual(["1 20:00", "2 20:00"]);
  });

  it.each(WAYS)("two dates stay two, %s", async (way) => {
    const j = await start([fromLast(1, "20:00")], ["1 20:00"]);
    await j.change("2 22:00", [fromLast(1, "19:00")]);
    await j.take(way, "2 22:05", "2 20:00");
    await j.take(way, "3 19:10", "3 20:00");
    await j.take(way, "4 19:10", "4 19:00");
    expect(await stored(j)).toEqual([
      "1 20:00",
      "2 19:00",
      "3 19:00",
      "4 19:00",
    ]);
  });

  // 20:00 is there before and after, so the other time is the one that moved.
  const PAIRS: Array<[string, Plan[], Plan[], string[]]> = [
    [
      "both counted",
      [fromLast(1, "08:00"), fromLast(1, "20:00")],
      [fromLast(1, "20:00"), fromLast(1, "22:00")],
      ["2 20:00", "2 22:00"],
    ],
    [
      "both fixed",
      [daily("08:00", "20:00")],
      [daily("20:00", "22:00")],
      ["2 08:00", "2 20:00"],
    ],
  ];
  it.each(PAIRS)(
    "two times, one at the other's now, %s",
    async (_, before, after, both) => {
      for (const way of WAYS) {
        for (const names of [
          ["08:00", "20:00"],
          ["20:00", "08:00"],
        ]) {
          await truncateAllTables(prisma);
          const j = await start(before, ["1 08:00", "1 20:00"]);
          await j.change("2 22:30", after);
          await j.take(way, "2 22:35", `2 ${names[0]}`);
          await j.take(way, "2 22:40", `2 ${names[1]}`);
          await j.take(way, "2 22:45", `2 ${names[0]}`);
          expect([way, names, ...(await stored(j))]).toEqual([
            way,
            names,
            "1 08:00",
            "1 20:00",
            ...both,
          ]);
        }
      }
    },
  );

  it.each(WAYS)("there and back, %s", async (way) => {
    for (const names of [
      ["20:00", "19:00"],
      ["19:00", "20:00"],
    ]) {
      await truncateAllTables(prisma);
      const j = await start([fromLast(1, "20:00")], ["1 20:00"]);
      await j.change("2 21:00", [fromLast(1, "19:00")]);
      await j.change("2 22:00", [fromLast(1, "20:00")]);
      await j.take(way, "2 22:05", `2 ${names[0]}`);
      const again = await j.take(way, "2 22:06", `2 ${names[1]}`);
      expect([names, again.alreadyTaken]).toEqual([names, true]);
      expect(await stored(j)).toEqual(["1 20:00", "2 20:00"]);
    }
  });
});

describe("an earlier take sent late is a take of its own", () => {
  const BESIDE = daily("13:00");
  // Plan before, when it was changed, plan after, the name the list gives, the
  // take on record, and the earlier one under its name of the old plan.
  const CASES: Array<[string, Plan, string, Plan, string, string, string]> = [
    ["1 to 2", fromLast(1, NINE), "2 12:00", fromLast(2, NINE), "2", "4", "3"],
    ["1 to 3", fromLast(1, NINE), "2 12:00", fromLast(3, NINE), "2", "4", "3"],
    ["1 to 7", fromLast(1, NINE), "2 12:00", fromLast(7, NINE), "2", "6", "4"],
    [
      "every 2, 20:00 to 19:00",
      fromLast(2, "20:00"),
      "3 22:00",
      fromLast(2, "19:00"),
      "3",
      "6",
      "4",
    ],
    [
      "every 2, 20:00 to 19:00, the same date",
      fromLast(2, "20:00"),
      "3 22:00",
      fromLast(2, "19:00"),
      "3",
      "5",
      "3",
    ],
  ];
  const takes = (j: Journey) =>
    prisma.medicationIntakeEvent
      .findMany({
        where: {
          medicationId: j.medicationId,
          deletedAt: null,
          takenAt: { gt: at("2 00:00") },
        },
        orderBy: { takenAt: "asc" },
      })
      .then((rows) => rows.map((row) => clockOf(row.takenAt)));
  /** One entry of a phone's queue, sent at `when`. */
  const send = async (
    j: Journey,
    when: string,
    taken: string,
    named: string,
    key: string,
    pin = false,
  ) => {
    vi.setSystemTime(at(when));
    const res = await callRoute(bulkPOST, {
      method: "POST",
      route: "/api/medications/intake/bulk",
      auth: j.auth,
      body: {
        entries: [
          {
            medicationId: j.medicationId,
            skipped: false,
            takenAt: at(taken).toISOString(),
            scheduledFor: at(named).toISOString(),
            ...(pin && { forceSlotInstant: at(named).toISOString() }),
            idempotencyKey: key,
          },
        ],
      },
    });
    expect(res.status).toBeLessThan(300);
    return (res.data as { entries: Array<{ status: string }> }).entries[0]!
      .status;
  };

  it.each(CASES)("%s", async (_, before, when, after, open, late, early) => {
    const was = before.times[0]!;
    const is = after.times[0]!;
    for (const beside of [[], [BESIDE]]) {
      for (const pin of [false, true]) {
        await truncateAllTables(prisma);
        const j = await start([before, ...beside], [`1 ${was}`]);
        await j.change(when, [after, ...beside]);
        const first = clockOf(later(`${late} ${is}`, 60));
        const offline = clockOf(later(`${early} ${was}`, 5));
        await j.take("page", first, `${open} ${is}`);
        const now = clockOf(later(first, 5));
        if (pin) await send(j, now, offline, `${early} ${was}`, "pin", true);
        await send(j, now, offline, `${early} ${was}`, "name");
        expect([pin, ...(await takes(j))]).toEqual([pin, offline, first]);
        // Sent again it is the same one.
        expect(await send(j, now, offline, `${early} ${was}`, "again")).toBe(
          "alreadyTaken",
        );
        expect(await takes(j)).toHaveLength(2);
      }
    }
  });

  it.each(CASES)(
    "two taps of one dose stay one, %s",
    async (_, before, when, after, open, late, early) => {
      const was = before.times[0]!;
      const is = after.times[0]!;
      const first = clockOf(later(`${late} ${is}`, 60));
      // Later than the take on record, or within two hours before it.
      for (const minutes of [-90, 1, 125, 300]) {
        await truncateAllTables(prisma);
        const j = await start([before], [`1 ${was}`]);
        await j.change(when, [after]);
        await j.take("page", first, `${open} ${is}`);
        const second = clockOf(later(first, minutes));
        const now = clockOf(later(first, Math.max(minutes, 5)));
        expect([
          minutes,
          await send(j, now, second, `${early} ${was}`, "tap"),
        ]).toEqual([minutes, "alreadyTaken"]);
        expect(await takes(j)).toEqual([first]);
      }
    },
  );

  it.each([2, 3, 7])(
    "a phone on the old plan for days, now every %i",
    async (every) => {
      const MOVED: Array<[string, Plan]> = [
        ["2 12:00", fromLast(every, NINE)],
        ["2 12:00", fromLast(1, "12:00")],
      ];
      for (const [when, after] of MOVED) {
        for (const beside of [[], [BESIDE]]) {
          for (const order of ["oldest first", "newest first"]) {
            // The 3rd is a date of every two days, and the take of the 4th
            // stands on it: a name that is answered is that dose.
            if (every === 2 && order === "newest first") continue;
            await truncateAllTables(prisma);
            const j = await start([fromLast(1, NINE), ...beside], ["1 09:00"]);
            await j.change(when, [after, ...beside]);
            const queue = ["3", "4", "5"];
            if (order === "newest first") queue.reverse();
            for (const day of queue) {
              await send(j, "5 20:00", `${day} 09:05`, `${day} 09:00`, day);
            }
            expect([after, order, ...(await takes(j))]).toEqual([
              after,
              order,
              "3 09:05",
              "4 09:05",
              "5 09:05",
            ]);
          }
        }
      }
    },
  );

  it("is stored beside a skip", async () => {
    const j = await start([fromLast(1, NINE)], ["1 09:00"]);
    await j.change("2 12:00", [fromLast(3, NINE)]);
    await j.skip("4 10:00", "2 09:00");
    await send(j, "4 10:05", "3 09:05", "3 09:00", "late");
    expect(await takes(j)).toEqual(["3 09:05"]);
  });
});
