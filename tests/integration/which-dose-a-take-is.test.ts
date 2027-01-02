/**
 * Which dose a take is, as one table. Every take is asked in this order, and the
 * first line that holds decides:
 *
 *   By its name (`named-slot.ts`)
 *   N1  the named dose holds a take             taken already, until the next
 *                                               dose of its plan is near
 *   N2  the day its plan was taken on           taken already
 *   N3  a dose of the plan, open or skipped     that dose; at most 6 h ahead,
 *                                               or the take inside its window
 *   N4  a later date of a plan counted from     the open dose of that plan; the
 *       the last dose                           date at most 6 h ahead
 *   N5  anything else                           as without a name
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
 * A skipped dose is never an open one in U1. "Taken already" is said of the
 * dose that is meant, never of another one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import {
  daily,
  fromLast,
  naming,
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
    rule: "N2",
    is: "two plans taken in one moment, the counted one named again",
    plans: [COUNTED, daily("12:30")],
    taken: run("12:30", 1, 3),
    before: [
      { take: "4 12:30", when: "4 12:10" },
      { take: "4 12:00", when: "4 12:10" },
    ],
    when: "4 12:40",
    name: "4 12:00",
    then: "repeat",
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
    is: "six hours ahead at most",
    plans: [COUNTED, TWICE],
    taken: ["1 12:00", ...beside(3)],
    when: "4 14:30",
    name: "4 20:00",
    then: "4 20:00",
  },
  {
    rule: "U1",
    is: "40 seconds are a minute: a second tablet beside an open dose",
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
    taken: ["1 12:00", ...beside(4)],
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
    const { plans, taken = [], before = [], when, name, then } = row;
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
    }
  });
});
