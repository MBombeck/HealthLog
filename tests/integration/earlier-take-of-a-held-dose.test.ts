/**
 * A dose holds a take, and a phone that had no connection then sends the one it
 * recorded days before, under the same dose. Answered "already taken" it was
 * lost. Near the take on record it is that one once more; further off, before
 * or after it, it is a tablet of its own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as statusPOST } from "@/app/api/medications/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";

import { callRoute } from "../kit/call-route";
import {
  at,
  clockOf,
  daily,
  fromLast,
  later,
  start,
  type Journey,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const NINE = "09:00";
const DAY = 24 * 60;
const DOORS = ["page", "batch", "refused pin", "entry"] as const;
type Door = (typeof DOORS)[number];

// A test here plays up to 32 journeys, each on an empty database. That is 40
// seconds on a fast CI runner and over a minute on a slow one.
vi.setConfig({ testTimeout: 180_000 });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
});
afterEach(() => vi.useRealTimers());

const takes = (j: Journey) =>
  prisma.medicationIntakeEvent
    .findMany({
      where: {
        medicationId: j.medicationId,
        deletedAt: null,
        takenAt: { gt: at("1 12:00") },
      },
      orderBy: [{ takenAt: "asc" }, { id: "asc" }],
    })
    .then((rows) => rows.map((row) => clockOf(row.takenAt)));

/** The entry the nightly pass made for a dose. */
const entryOf = (j: Journey, dose: string) =>
  prisma.medicationIntakeEvent.upsert({
    where: {
      userId_medicationId_scheduledFor: {
        userId: j.user.id,
        medicationId: j.medicationId,
        scheduledFor: at(dose),
      },
    },
    create: {
      userId: j.user.id,
      medicationId: j.medicationId,
      scheduledFor: at(dose),
      source: "REMINDER",
    },
    update: {},
  });

let sent = 0;
/** Whether the take, sent at `now`, was answered "already taken". */
async function send(
  j: Journey,
  door: Door,
  now: string,
  taken: Date | string,
  dose: string,
  key = `take-${++sent}`,
  mayRefuse = false,
): Promise<boolean> {
  const entry = door === "entry" ? await entryOf(j, dose) : null;
  vi.setSystemTime(at(now));
  const takenAt = (typeof taken === "string" ? at(taken) : taken).toISOString();
  const body = {
    takenAt,
    skipped: false,
    scheduledFor: at(dose).toISOString(),
    idempotencyKey: key,
  };
  if (entry) {
    const res = await callRoute(statusPOST, {
      method: "POST",
      route: "/api/medications/intake",
      auth: j.auth,
      body: { intakeId: entry.id, status: "taken", takenAt },
    });
    // An open entry left on the old time: its dose is taken on the new one.
    if (mayRefuse && [404, 422].includes(res.status)) return true;
    expect(res.status).toBe(200);
    return (res.data as { alreadyTaken: boolean }).alreadyTaken;
  }
  if (door === "page") {
    const res = await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id: j.medicationId },
      auth: j.auth,
      body,
    });
    expect(res.status).toBeLessThan(300);
    return (res.data as { alreadyTaken?: boolean }).alreadyTaken === true;
  }
  const batch = async (pin: boolean, entryKey: string) => {
    const res = await callRoute(bulkPOST, {
      method: "POST",
      route: "/api/medications/intake/bulk",
      auth: j.auth,
      body: {
        entries: [
          {
            ...body,
            idempotencyKey: entryKey,
            medicationId: j.medicationId,
            ...(pin && { forceSlotInstant: body.scheduledFor }),
          },
        ],
      },
    });
    return (res.data as { entries: Array<{ status: string }> }).entries[0]!
      .status;
  };
  if (door === "refused pin") await batch(true, `${key}-pin`);
  return (await batch(false, key)) === "alreadyTaken";
}

describe.each(DOORS)("sent by %s", (door) => {
  it.each([1, 2, 3, 7])(
    "one before or after the limit is its own, every %i",
    async (every) => {
      const dose = `${1 + every} ${NINE}`;
      const early = `${1 + every} 09:05`;
      const limit = every * DAY - Math.min(DAY, (every * DAY) / 2);
      for (const beside of [[], [daily("13:00")]]) {
        for (const minutes of [
          1,
          175,
          limit - 10,
          limit + 10,
          2 * every * DAY,
        ]) {
          for (const order of ["newest first", "oldest first"]) {
            await truncateAllTables(prisma);
            const j = await start(
              [fromLast(every, NINE), ...beside],
              ["1 09:00"],
            );
            await entryOf(j, dose);
            const late = clockOf(later(early, minutes));
            const now = clockOf(later(late, 5));
            const [first, second] =
              order === "newest first" ? [late, early] : [early, late];
            await send(j, "page", now, first, dose);
            const repeat = await send(j, door, now, second, dose, "second");
            const label = [minutes, order];
            expect([...label, repeat]).toEqual([...label, minutes < limit]);
            expect([...label, ...(await takes(j))]).toEqual([
              ...label,
              ...(minutes < limit ? [first] : [early, late]),
            ]);
            // Sent once more it is the one that is there.
            await send(j, door, now, second, dose, "once more");
            expect(await takes(j)).toHaveLength(minutes < limit ? 1 : 2);
          }
        }
      }
    },
  );

  it("one at the planned time says nothing about when it was taken", async () => {
    const j = await start([fromLast(1, NINE)], ["1 09:00"]);
    await entryOf(j, "2 09:00");
    await send(j, "page", "4 09:10", "4 09:05", "2 09:00");
    if (door !== "page" && door !== "batch") {
      expect(await send(j, door, "4 09:20", "2 09:00", "2 09:00")).toBe(true);
    } else {
      await send(j, door, "4 09:20", "2 09:00", "2 09:00");
    }
    expect(await takes(j)).toEqual(["4 09:05"]);
    // Seconds beside it, it is a tap.
    const tap = new Date(+at("2 09:00") + 23_000);
    expect(await send(j, door, "4 09:30", tap, "2 09:00")).toBe(false);
    expect(await takes(j)).toEqual(["2 09:00", "4 09:05"]);
  });

  it("stands beside an entry of its very moment", async () => {
    for (const answered of [false, true]) {
      await truncateAllTables(prisma);
      const j = await start([fromLast(1, NINE)], ["1 09:00"]);
      await entryOf(j, "2 09:00");
      await entryOf(j, "3 09:00");
      await send(j, "page", "5 09:10", "5 09:05", "2 09:00");
      if (answered) await send(j, "page", "5 09:15", "3 12:30", "3 09:00");
      // Two days and more before the take on record, on the next dose's minute.
      expect(await send(j, door, "5 09:20", "3 09:00", "2 09:00")).toBe(false);
      expect(await takes(j)).toEqual(
        answered ? ["3 09:00", "3 12:30", "5 09:05"] : ["3 09:00", "5 09:05"],
      );
    }
  });

  it("is no repeat of another plan's dose", async () => {
    // The batch takes two within a minute for one where the other dose was
    // ticked at its very planned time.
    const near = door === "page" || door === "entry" ? [0, 20] : [];
    for (const fixed of ["09:05", "08:40"]) {
      // Ticked at its very time, as an older app sends it, and after it.
      for (const offset of [0, 7, 451]) {
        for (const seconds of [...near, 90, 45 * 60, 110 * 60]) {
          await truncateAllTables(prisma);
          const j = await start(
            [fromLast(1, NINE), daily(fixed)],
            ["1 09:00", `1 ${fixed}`],
          );
          await entryOf(j, "2 09:00");
          const injection = new Date(+at(`2 ${fixed}`) + offset * 1000);
          const tablet = new Date(+injection + seconds * 1000);
          await send(j, "page", clockOf(injection), injection, `2 ${fixed}`);
          await send(j, "page", "3 10:00", "3 10:00", "2 09:00");
          const label = [fixed, offset, seconds];
          for (const again of [false, true]) {
            const answer = await send(j, door, "3 10:05", tablet, "2 09:00");
            expect([...label, answer]).toEqual([...label, again]);
            expect([...label, ...(await takes(j))]).toEqual([
              ...label,
              clockOf(injection),
              clockOf(tablet),
              "3 10:00",
            ]);
          }
        }
      }
    }
  });

  /**
   * The first weekly dose, of the 1st, stays open, the daily tablets are
   * ticked, and a phone without a connection keeps the weekly ones of the 8th
   * and the 15th. By its entry such a date is refused, never answered.
   */
  const offlineBesideDaily = async () => {
    await truncateAllTables(prisma);
    const j = await start([fromLast(7, NINE), daily("08:00")], []);
    for (let day = 1; day <= 18; day++) {
      await send(j, "page", `${day} 08:03`, `${day} 08:03`, `${day} 08:00`);
    }
    return j;
  };
  const weekly = async (j: Journey) =>
    (await takes(j)).filter((clock) => !clock.endsWith("08:03"));
  const ORDERS = [
    ["8", "15"],
    ["15", "8"],
  ];

  it.skipIf(door === "entry")(
    "one on a date the count has left is no repeat of another plan's dose",
    async () => {
      for (const time of ["09:05", "12:00"]) {
        for (const days of ORDERS) {
          const j = await offlineBesideDaily();
          // Ticked on another device: the plan counts from the 19th now.
          await send(j, "page", "19 13:51", "19 13:51", "1 09:00");
          for (const round of ["sent", "sent again"]) {
            for (const day of days) {
              await send(j, door, "19 16:51", `${day} ${time}`, `${day} 09:00`);
            }
            expect([time, days, round, ...(await weekly(j))]).toEqual([
              time,
              days,
              round,
              `8 ${time}`,
              `15 ${time}`,
              "19 13:51",
            ]);
          }
        }
      }
    },
  );

  it.skipIf(door === "entry")(
    "nor is one of a phone that missed a change of plan",
    async () => {
      for (const every of [3, 5]) {
        for (const days of ORDERS) {
          const j = await offlineBesideDaily();
          await j.change("15 13:42", [fromLast(every, NINE), daily("08:00")]);
          for (const day of days) {
            await send(j, door, "19 16:51", `${day} 09:05`, `${day} 09:00`);
          }
          expect([every, days, ...(await weekly(j))]).toEqual([
            every,
            days,
            "8 09:05",
            "15 09:05",
          ]);
        }
      }
    },
  );

  it.skipIf(door === "entry")(
    "but a second tap on its own plan's dose is one",
    async () => {
      const j = await offlineBesideDaily();
      await send(j, "page", "19 13:51", "19 13:51", "1 09:00");
      // From a list that still shows the 15th, and the tablet of that morning.
      for (const [taken, dose] of [
        ["19 13:55", "15 09:00"],
        ["15 08:20", "15 08:00"],
      ] as const) {
        expect([dose, await send(j, door, "19 16:51", taken, dose)]).toEqual([
          dose,
          true,
        ]);
      }
      expect(await weekly(j)).toEqual(["19 13:51"]);
    },
  );

  it.skipIf(door === "entry")(
    "also where another plan's tablet is nearer to it",
    async () => {
      for (const other of [daily("13:00"), fromLast(3, "13:00")]) {
        for (const first of ["1 09:00", "15 09:00"]) {
          for (const [tap, second] of [
            ["19 13:51", "19 13:20"],
            ["19 14:40", "19 13:30"],
            ["19 13:20", "19 13:51"],
          ] as const) {
            await truncateAllTables(prisma);
            const j = await start([fromLast(7, NINE), other], []);
            for (let day = 1; day <= 19; day += other.every ?? 1) {
              const tablet = `${day} 13:03`;
              await send(j, "page", tablet, tablet, `${day} 13:00`);
            }
            await send(j, "page", tap, tap, first);
            const before = await takes(j);
            for (const name of ["8 09:00", "15 09:00"]) {
              await send(j, door, "19 16:51", second, name);
              expect([first, tap, name, ...(await takes(j))]).toEqual([
                first,
                tap,
                name,
                ...before,
              ]);
            }
          }
        }
      }
    },
  );

  it.skipIf(door === "entry")(
    "nor where one of the plans has another time since",
    async () => {
      for (const after of [
        [fromLast(3, "09:30"), daily("08:00")],
        [fromLast(3, NINE), daily("08:30")],
      ]) {
        await truncateAllTables(prisma);
        const j = await start([fromLast(3, NINE), daily("08:00")], []);
        for (let day = 1; day <= 6; day++) {
          const tablet = `${day} 08:03`;
          await send(j, "page", tablet, tablet, `${day} 08:00`);
        }
        await send(j, "page", "6 13:51", "6 13:51", "1 09:00");
        await j.change("6 14:30", after);
        for (const round of ["sent", "sent again"]) {
          // The dose of the 1st is open, and no date of the count is the 5th.
          await send(j, door, "6 16:51", "5 09:05", "5 09:00");
          expect([round, ...(await weekly(j))]).toEqual([
            round,
            "5 09:05",
            "6 13:51",
          ]);
        }
      }
    },
  );

  it.skipIf(door === "entry")(
    "one dose ticked under its old and its new time is one",
    async () => {
      // Alone, and beside a tablet nearer to the second tap than the first.
      for (const other of [[], [daily("13:00")]]) {
        for (const [first, second] of [
          ["19 13:51", "19 13:20"],
          ["19 13:20", "19 13:51"],
        ] as const) {
          // The open dose, and where tablets lie near it a later date as well.
          const day = other.length > 0 ? "15" : "1";
          for (const [one, two] of [
            ["1 09:00", `${day} 09:00`],
            [`${day} 09:30`, `${day} 09:00`],
            [`${day} 09:00`, `${day} 09:30`],
          ] as const) {
            await truncateAllTables(prisma);
            const j = await start([fromLast(7, NINE), ...other], []);
            for (let day = 1; other.length > 0 && day <= 18; day++) {
              const tablet = `${day} 13:03`;
              await send(j, "page", tablet, tablet, `${day} 13:00`);
            }
            await j.change("19 10:00", [fromLast(7, "09:30"), ...other]);
            if (other.length > 0) {
              await send(j, "page", "19 13:03", "19 13:03", "19 13:00");
            }
            await send(j, "page", first, first, one);
            const before = await takes(j);
            await send(j, door, "19 16:51", second, two);
            const label = [other.length, first, one, two];
            expect([...label, ...(await takes(j))]).toEqual([
              ...label,
              ...before,
            ]);
          }
        }
      }
    },
  );

  it("every dose of a phone that was offline is stored in any order", async () => {
    const days = ["2", "3", "4"];
    const orders = [
      [0, 1, 2],
      [2, 1, 0],
      [1, 2, 0],
      [2, 0, 1],
      [0, 2, 1],
      [1, 0, 2],
    ];
    for (const order of orders) {
      await truncateAllTables(prisma);
      const j = await start([fromLast(1, NINE)], ["1 09:00"]);
      for (const day of days) await entryOf(j, `${day} 09:00`);
      for (const i of order) {
        const day = days[i]!;
        // Minutes apart from day to day, as people are.
        await send(j, door, "5 08:00", `${day} 09:0${3 + i}`, `${day} 09:00`);
      }
      expect([order, ...(await takes(j))]).toEqual([
        order,
        "2 09:03",
        "3 09:04",
        "4 09:05",
      ]);
    }
  });

  it("and of one that kept the old daily plan", async () => {
    for (const every of [2, 3, 7]) {
      for (const days of [
        ["3", "4", "5", "6"],
        ["6", "5", "4", "3"],
        ["5", "3", "6", "4"],
      ]) {
        await truncateAllTables(prisma);
        const j = await start([fromLast(1, NINE)], ["1 09:00"]);
        await j.change("2 12:00", [fromLast(every, NINE)]);
        for (const day of days) {
          await send(j, door, "7 08:00", `${day} 09:0${day}`, `${day} 09:00`);
        }
        expect([every, days, ...(await takes(j))]).toEqual([
          every,
          days,
          "3 09:03",
          "4 09:04",
          "5 09:05",
          "6 09:06",
        ]);
      }
    }
  });
});

it.each(DOORS)(
  "one dose of two plans tapped twice is one, first by %s",
  async (first) => {
    for (const fixed of ["09:05", "08:30"]) {
      for (const second of DOORS) {
        for (const [dose, moved] of [
          ["2 09:00", false],
          ["3 09:00", true],
        ] as const) {
          for (const minutes of [0, 50]) {
            await truncateAllTables(prisma);
            const j = await start(
              [fromLast(1, NINE), daily(fixed)],
              ["1 09:00", `1 ${fixed}`],
            );
            if (moved) {
              await send(j, "page", "2 09:02", "2 09:02", "2 09:00");
              await j.change("2 12:00", [fromLast(1, "10:00"), daily(fixed)]);
            }
            const day = dose.slice(0, 1);
            await entryOf(j, dose);
            const injection = `${day} 09:12`;
            await send(j, "page", injection, injection, `${day} ${fixed}`);
            const tablet = `${day} 10:03`;
            const before = (await takes(j)).length;
            // The page that was loaded after the change names the new time.
            const now = moved && first !== "entry" ? `${day} 10:00` : dose;
            await send(j, first, tablet, tablet, now);
            const again = clockOf(later(tablet, minutes));
            await send(j, second, again, again, dose, undefined, moved);
            const label = [fixed, first, second, moved, minutes];
            expect([...label, (await takes(j)).length - before]).toEqual([
              ...label,
              1,
            ]);
          }
        }
      }
    }
  },
);

it("a plan that was daily weeks ago has the limit of its own rhythm", async () => {
  // Two people tick one weekly dose, two days apart.
  for (const [changed, doubled] of [
    ["20 12:00", true],
    ["2 12:00", false],
  ] as const) {
    await truncateAllTables(prisma);
    const j = await start(
      [fromLast(1, NINE)],
      [changed === "2 12:00" ? "2 09:00" : "20 09:00"],
    );
    await j.change(changed, [fromLast(7, NINE)]);
    const dose = changed === "2 12:00" ? "23 09:00" : "27 09:00";
    if (changed === "2 12:00") {
      await send(j, "page", "9 09:10", "9 09:05", "9 09:00");
      await send(j, "page", "16 09:10", "16 09:05", "16 09:00");
    }
    const before = (await takes(j)).length;
    await send(
      j,
      "page",
      clockOf(later(dose, 2 * DAY)),
      clockOf(later(dose, 2 * DAY)),
      dose,
    );
    await send(
      j,
      "batch",
      clockOf(later(dose, 2 * DAY + 5)),
      clockOf(later(dose, 5)),
      dose,
    );
    expect([changed, (await takes(j)).length - before]).toEqual([
      changed,
      doubled ? 2 : 1,
    ]);
  }
});

it("a repeat of an entry without a time of its own stays with it", async () => {
  const j = await start([fromLast(1, NINE)], ["1 09:00"]);
  const entry = await entryOf(j, "2 09:00");
  await send(j, "page", "4 09:10", "4 09:05", "2 09:00");
  const res = await callRoute(statusPOST, {
    method: "POST",
    route: "/api/medications/intake",
    auth: j.auth,
    body: { intakeId: entry.id, status: "taken" },
  });
  expect((res.data as { alreadyTaken: boolean }).alreadyTaken).toBe(true);
  expect(await takes(j)).toEqual(["4 09:05"]);
});

describe.each(DOORS.slice(0, 3))("a later date of the dose, by %s", (door) => {
  const weekly = () => start([fromLast(7, NINE)], ["-6 09:00"], "-6 00:00");

  // The reminder armed before the dose was missed names the date after it.
  it.each([
    ["1 09:00", "8 09:00", "7 13:20"],
    ["8 09:00", "8 09:00", "7 13:20"],
    ["8 09:00", "1 09:00", "7 13:20"],
    ["1 09:00", "8 09:00", "9 13:20"],
    ["8 09:00", "8 09:00", "9 13:20"],
    ["1 09:00", "15 09:00", "19 13:20"],
    ["15 09:00", "15 09:00", "19 13:20"],
  ])("is that dose once more: %s, then %s", async (card, reminder, first) => {
    for (const minutes of [5, 31, 120, -31]) {
      await truncateAllTables(prisma);
      const j = await weekly();
      const second = clockOf(later(first, minutes));
      const now = clockOf(later(first, 130));
      expect(await send(j, "page", now, first, card)).toBe(false);
      expect([minutes, await send(j, door, now, second, reminder)]).toEqual([
        minutes,
        true,
      ]);
      expect(await takes(j)).toEqual([first]);
    }
  });

  it.each([
    ["15 09:30", "15 09:30"],
    ["1 09:00", "15 09:00"],
    ["1 09:30", "15 09:30"],
  ])("with the time moved that day: %s, then %s", async (card, reminder) => {
    const j = await weekly();
    await j.change("19 08:10", [fromLast(7, "09:30")]);
    await send(j, "page", "19 13:20", "19 13:20", card);
    expect(await send(j, door, "19 16:51", "19 13:51", reminder)).toBe(true);
    expect(await takes(j)).toEqual(["19 13:20"]);
  });

  it("is a dose of its own after two hours, as is the next one", async () => {
    for (const [minutes, name] of [
      [121, "8 09:00"],
      [300, "8 09:00"],
      [31, "14 09:00"],
    ] as const) {
      await truncateAllTables(prisma);
      const j = await weekly();
      const second = clockOf(later("7 13:20", minutes));
      await send(j, "page", "7 13:20", "7 13:20", "1 09:00");
      expect(await send(j, door, second, second, name)).toBe(false);
      expect(await takes(j)).toEqual(["7 13:20", second]);
    }
  });
});
