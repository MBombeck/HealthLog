/**
 * After a change of its rhythm a plan has one open dose, under one date. The
 * list named the 2nd, the card the 3rd, both were reminded, and a tap on each
 * stored two tablets for one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { reminderPhaseAt } from "@/lib/jobs/reminder-phases";
import { DEFAULT_PHASE_CONFIG } from "@/lib/medications/reminder-phase-config";
import {
  loadReminderSlots,
  reminderSlotKey,
} from "@/lib/medications/scheduling/reminder-slots";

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
