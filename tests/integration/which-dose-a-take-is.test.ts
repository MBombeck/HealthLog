/**
 * Which dose a take is, as one table. Every take is asked in this order, and the
 * first line that holds decides:
 *
 *   By its name (`named-slot.ts`)
 *   N1  the named dose holds a take             taken already, until the next
 *                                               dose of its plan is near
 *   N2  the day its plan was taken on           taken already within 2 h of that
 *                                               take, later the dose of that day
 *   N3  a dose of the plan, open or skipped     that dose; at most 6 h ahead,
 *                                               or the take inside its window
 *   N4  a later date of a plan counted from     the open dose of that plan; the
 *       the last dose                           date at most 6 h ahead
 *   N5  a date its counted plan went past       that dose, taken or skipped;
 *                                               never one of another plan
 *   N6  anything else                           as without a name
 *
 *   Without one (`take-among-plans.ts`)
 *   U1  a take recorded a moment ago            taken already: within a minute
 *                                               when an open dose has passed,
 *                                               5 min when one is open within
 *                                               2 h ahead, 2 h when none is
 *   U2  the nearest open dose                   that dose: 2 h after, 1 h before
 *                                               (fixed days: 2 h). A later date
 *                                               of a counted plan counts as due
 *   U3  a skipped dose, as near                 that dose, when none is open
 *   U4  the only dose overdue                   that dose
 *   U5  two of them, or none                    an extra dose
 *
 *   Skipped, not taken (`rolling-plans.ts`)
 *   S1  on the time a change of plan gave it    that dose, open since before
 *   S2  two open dates within a minute          two skips, each on its date;
 *                                               the same one twice is one
 *                                               (`answer-to-a-passed-date`)
 *
 * The plans are read as they stood on the day of the take, also for one entered
 * weeks later. A skipped dose is never an open one in U1. "Taken already" is
 * said of the dose that is meant, never of another one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { callRoute } from "../kit/call-route";
import {
  at,
  clockOf,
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

interface Row {
  rule: string;
  is: string;
  plans: Plan[];
  /** Taken on their minute. */
  taken?: string[];
  /** What is recorded first. A take of "" names no dose. */
  before?: Array<
    | { skip: string; when: string }
    | { take: string; when: string }
    | { extra: string }
    | { change: string; to: Plan[] }
  >;
  when: string;
  name?: string;
  /** The slot it is stored on, or `repeat`. */
  then: string;
  /** Still asked for afterwards. */
  open?: string;
}

const COUNTED = fromLast(3, "12:00");
const TWICE = daily("08:00", "20:00");
const beside = (days: number) => [
  ...run("08:00", 1, days),
  ...run("20:00", 1, days),
];

const TABLE: Row[] = [
  {
    rule: "N1",
    is: "the dose just taken",
    plans: [COUNTED, TWICE],
    taken: ["1 12:00", ...beside(3)],
    before: [{ take: "4 12:00", when: "4 12:02" }],
    when: "4 12:30",
    name: "4 12:00",
    then: "repeat",
  },
  {
    rule: "N2",
    is: "missed on the 1st, taken on the 4th, the 4th named again",
    plans: [COUNTED, TWICE],
    taken: beside(3),
    before: [{ take: "4 12:00", when: "4 12:02" }],
    when: "4 12:30",
    name: "4 12:00",
    then: "repeat",
  },
  {
    rule: "N2",
    is: "alone, the same",
    plans: [COUNTED],
    before: [{ take: "4 12:00", when: "4 12:02" }],
    when: "4 12:30",
    name: "4 12:00",
    then: "repeat",
  },
  {
    rule: "N2",
    is: "alone, taken without a name first",
    plans: [COUNTED],
    before: [{ take: "", when: "4 12:02" }],
    when: "4 12:30",
    name: "4 12:00",
    then: "repeat",
  },
  {
    rule: "N2",
    is: "not by an extra dose of that day",
    plans: [COUNTED, TWICE],
    taken: beside(3),
    before: [{ extra: "4 10:00" }],
    when: "4 12:30",
    name: "4 12:00",
    then: "1 12:00",
  },
  // The day's own dose, hours after the overdue one: two times of taking.
  {
    rule: "N2",
    is: "daily, yesterday's taken at night, today's named in the morning",
    plans: [fromLast(1, "08:00")],
    taken: ["1 08:00", "2 08:00"],
    before: [{ take: "3 08:00", when: "4 00:30" }],
    when: "4 08:10",
    name: "4 08:00",
    then: "4 08:00",
  },
  {
    rule: "N2",
    is: "every 7 days, the overdue one taken in the morning, today's at night",
    plans: [fromLast(7, "20:00")],
    before: [{ take: "1 20:00", when: "8 07:00" }],
    when: "8 20:05",
    name: "8 20:00",
    then: "8 20:00",
  },
  {
    rule: "N2",
    is: "the same beside a daily plan, whose dose stays open",
    plans: [fromLast(7, "20:00"), daily("21:00")],
    taken: run("21:00", 1, 7),
    before: [{ take: "1 20:00", when: "8 07:00" }],
    when: "8 20:05",
    name: "8 20:00",
    then: "8 20:00",
    open: "8 21:00",
  },
  ...[COUNTED, fromLast(2, "12:00"), fromLast(7, "12:00")].map((plan) => ({
    rule: "N3",
    is: `every ${plan.every} days, beside a daily plan removed since`,
    plans: [plan, TWICE],
    taken: ["1 12:00", ...beside(plan.every!)],
    before: [
      { take: `${1 + plan.every!} 08:00`, when: `${1 + plan.every!} 08:03` },
      { change: `${1 + plan.every!} 11:40`, to: [plan] },
    ],
    when: `${1 + plan.every!} 12:25`,
    name: `${1 + plan.every!} 12:00`,
    then: `${1 + plan.every!} 12:00`,
  })),
  {
    rule: "N4",
    is: "a missed one by a later date, the daily plan removed since",
    plans: [COUNTED, TWICE],
    taken: beside(3),
    before: [
      { take: "4 08:00", when: "4 08:03" },
      { change: "4 11:40", to: [COUNTED] },
    ],
    when: "4 12:25",
    name: "4 12:00",
    then: "1 12:00",
  },
  {
    rule: "N3",
    is: "skipped, and taken after all",
    plans: [COUNTED, TWICE],
    taken: ["1 12:00", ...beside(3)],
    before: [{ skip: "4 08:00", when: "4 08:05" }],
    when: "4 09:00",
    name: "4 08:00",
    then: "4 08:00",
  },
  {
    rule: "N3",
    is: "open before a change to fixed days, the one before it skipped",
    plans: [COUNTED],
    taken: ["1 12:00"],
    before: [
      { skip: "4 12:00", when: "4 12:05" },
      { change: "11 22:10", to: [onDays("SU,TU,TH", "12:00")] },
      { take: "12 12:00", when: "11 22:55" },
    ],
    when: "12 07:12",
    name: "7 12:00",
    then: "7 12:00",
  },
  {
    rule: "N3",
    is: "six hours ahead at most",
    plans: [COUNTED, TWICE],
    taken: ["1 12:00", ...beside(3)],
    when: "4 14:30",
    name: "4 20:00",
    then: "4 20:00",
  },
  {
    rule: "N5",
    is: "missed on the 4th, the 7th skipped: not the tablet of that evening",
    plans: [COUNTED, TWICE],
    taken: ["1 12:00", ...beside(7), "8 08:00"],
    before: [{ skip: "7 12:00", when: "7 12:03" }],
    when: "8 19:35",
    name: "4 12:00",
    then: "4 12:00",
    open: "8 20:00",
  },
  {
    rule: "U1",
    is: "a second tablet two minutes later, its dose just due",
    plans: [daily("08:00"), daily("08:30")],
    before: [{ take: "1 08:00", when: "1 08:29" }],
    when: "1 08:31",
    then: "1 08:30",
  },
  {
    rule: "U1",
    is: "only a skipped dose near: the take before, once more",
    plans: [daily("08:00"), fromLast(7, "09:00")],
    before: [
      { skip: "1 08:00", when: "1 08:40" },
      { take: "1 09:00", when: "1 09:30" },
    ],
    when: "1 09:38",
    then: "repeat",
  },
  {
    rule: "U1",
    is: "only a skipped dose ahead: the take before, once more",
    plans: [daily("08:00"), daily("09:30")],
    before: [
      { skip: "1 09:30", when: "1 08:10" },
      { take: "1 08:00", when: "1 08:20" },
    ],
    when: "1 08:30",
    then: "repeat",
  },
  {
    rule: "U2",
    is: "a later date of the missed one",
    plans: [COUNTED, TWICE],
    taken: beside(3),
    before: [{ take: "4 08:00", when: "4 08:03" }],
    when: "4 12:25",
    then: "1 12:00",
  },
  {
    rule: "U3",
    is: "the skipped one, when nothing else is open",
    plans: [daily("08:00"), daily("20:00")],
    before: [{ skip: "1 08:00", when: "1 08:05" }],
    when: "1 08:40",
    then: "1 08:00",
  },
  {
    rule: "U4",
    is: "the only one overdue, off its time of day",
    plans: [COUNTED, TWICE],
    taken: ["1 12:00", "5 08:00", ...beside(4)],
    when: "5 15:00",
    then: "4 12:00",
  },
  {
    rule: "U5",
    is: "two overdue, neither near",
    plans: [COUNTED, fromLast(3, "13:00"), TWICE],
    taken: ["1 12:00", "1 13:00", ...beside(4)],
    when: "5 16:30",
    then: "5 16:30",
  },
];

describe("which dose a take is", () => {
  it.each(TABLE)("$rule $is", async (row) => {
    const { plans, taken = [], before = [], when, name, then, open } = row;
    for (const way of ["page", "batch"] as const) {
      await truncateAllTables(getPrismaClient());
      const j = await start(plans, taken);
      for (const step of before) {
        if ("skip" in step) await j.skip(step.when, step.skip);
        else if ("take" in step)
          await j.take("page", step.when, step.take || undefined);
        else if ("extra" in step) await j.extra(step.extra);
        else await j.change(step.change, step.to);
      }
      expect(await j.take(way, when, name), way).toEqual(
        then === "repeat"
          ? { stored: null, alreadyTaken: true }
          : { stored: then, alreadyTaken: false },
      );
      // Taken, or taken before: nothing asks for it.
      const asked = await j.asked(when);
      for (const dose of [name, then].filter((d) => d?.includes(" "))) {
        expect(naming(asked, dose!), `${way} ${dose}`).toEqual([]);
      }
      if (open) expect(naming(asked, open), `${way} ${open}`).not.toEqual([]);
    }
  });
});

it("two plans taken in one moment, the counted one named again", async () => {
  const j = await start([COUNTED, daily("12:30")], run("12:30", 1, 3));
  const takenAt = at("4 12:10");
  await getPrismaClient().medicationIntakeEvent.createMany({
    data: ["4 12:30", "1 12:00"].map((slot) => ({
      userId: j.user.id,
      medicationId: j.medicationId,
      scheduledFor: at(slot),
      takenAt,
      attributionSource: "USER_PIN" as const,
      source: "WEB" as const,
    })),
  });
  expect(await j.take("page", "4 12:40", "4 12:00")).toEqual({
    stored: null,
    alreadyTaken: true,
  });
});

it.each(["page", "batch"] as const)(
  "a further take by the name of the dose taken is refused, %s",
  async (way) => {
    const j = await start([COUNTED, TWICE], ["1 12:00", ...beside(3)]);
    await j.take("page", "4 12:02", "4 12:00");
    const rows = () =>
      getPrismaClient().medicationIntakeEvent.count({
        where: { medicationId: j.medicationId, takenAt: { not: null } },
      });
    const before = await rows();
    for (const when of ["4 12:30", "4 15:00", "4 18:00"]) {
      expect(await j.take(way, when, "4 12:00"), when).toEqual({
        stored: null,
        alreadyTaken: true,
      });
    }
    // Under no other date either.
    expect(await rows()).toBe(before);
  },
);

it("a dose entered as an extra one is always stored, as itself", async () => {
  const j = await start([COUNTED, TWICE], ["1 12:00", ...beside(3)]);
  await j.take("page", "4 12:02", "4 12:00");
  for (const when of ["4 12:03", "4 12:30", "4 15:00", "4 19:50"]) {
    expect(await j.extra(when), when).toEqual({
      stored: when,
      alreadyTaken: false,
    });
  }
  expect(naming(await j.asked("4 19:55"), "4 20:00")).not.toEqual([]);
});

it.each([
  ["beside a weekly plan", [fromLast(14, "20:00"), fromLast(7, "08:00")]],
  ["beside a daily plan", [fromLast(14, "20:00"), daily("08:00")]],
])(
  "S1 a missed dose skipped after its time was changed, %s",
  async (_, plans) => {
    const j = await start(plans, ["1 20:00", "1 08:00"]);
    const moved = [fromLast(14, "19:00"), plans[1]!];
    await j.change("20 14:10", moved);
    expect(naming(await j.asked("20 14:11"), "15 19:00")).toContain("list");
    await j.skip("20 14:12", "15 19:00");
    expect(naming(await j.asked("20 14:15"), "15 19:00")).toEqual([]);
  },
);

it.each([
  ["without a name", false],
  ["by their names", true],
])("doses of two counted plans entered weeks later, %s", async (_, isNamed) => {
  const j = await start([fromLast(2, "12:00"), fromLast(7, "20:00")], []);
  const enter = async (day: number, clock: string, skipped = false) => {
    const takenAt = new Date(+at(`${day} ${clock}`) + 3 * 60_000);
    const slot = at(`${day} ${clock}`).toISOString();
    vi.setSystemTime(at("28 13:10"));
    const res = await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id: j.medicationId },
      auth: j.auth,
      body: {
        skipped,
        ...((skipped || isNamed) && { scheduledFor: slot }),
        ...(!skipped && { takenAt: takenAt.toISOString() }),
      },
    });
    expect(res.status).toBeLessThan(300);
  };
  for (let day = 1; day < 28; day++) {
    if (day % 2 === 1) await enter(day, "12:00", day === 1 || day === 7);
    if (day % 7 === 1) await enter(day, "20:00");
  }
  const rows = await getPrismaClient().medicationIntakeEvent.findMany({
    where: { medicationId: j.medicationId, takenAt: { not: null } },
  });
  const off = rows.filter(
    (r) => Math.abs(+r.takenAt! - +r.scheduledFor) > 5 * 60_000,
  );
  expect(off.map((r) => [clockOf(r.takenAt), clockOf(r.scheduledFor)])).toEqual(
    [],
  );
});

it("tomorrow's dose taken, then today's entered, then counted from the last", async () => {
  const j = await start(
    [COUNTED, daily("00:30")],
    ["1 12:00", ...run("00:30", 1, 3)],
  );
  await j.take("batch", "4 21:15", "5 00:30");
  await j.take("page", "4 21:20", "4 00:30");
  await j.change("4 23:45", [COUNTED, fromLast(1, "00:30")]);
  for (const when of ["5 00:15", "5 00:45", "5 09:00"]) {
    expect(naming(await j.asked(when), "5 00:30"), when).toEqual([]);
  }
});

it.each([
  ["daily", [fromLast(1, "08:00")], "3 08:00", "4 00:30", "4 08:00", "4 08:1"],
  [
    "every 7 days",
    [fromLast(7, "20:00")],
    "1 20:00",
    "8 07:00",
    "8 20:00",
    "8 20:1",
  ],
  [
    "every 7 days beside a daily plan",
    [fromLast(7, "20:00"), daily("21:00")],
    "1 20:00",
    "8 07:00",
    "8 20:00",
    "8 20:1",
  ],
] as Array<[string, Plan[], string, string, string, string]>)(
  "the day's own dose, hours after the overdue one, sent twice is one, %s",
  async (_, plans, overdue, first, named, minute) => {
    for (const [one, two] of [
      ["page", "batch"],
      ["batch", "page"],
    ] as const) {
      await truncateAllTables(getPrismaClient());
      const j = await start(plans, []);
      await j.take("page", first, overdue);
      expect((await j.take(one, `${minute}0`, named)).alreadyTaken).toBe(false);
      expect(await j.take(two, `${minute}4`, named), two).toEqual({
        stored: null,
        alreadyTaken: true,
      });
    }
  },
);
