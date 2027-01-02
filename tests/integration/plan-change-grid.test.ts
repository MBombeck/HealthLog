/**
 * Every plan changed into every other, by what became of the last dose and when
 * the change came. The rule is written down here (`expectedDoses`), not read
 * from the code:
 *
 *   - A dose taken or skipped is over. The new plan has none for the same day,
 *     unless it has a second one that day.
 *   - A new plan of once a week or more rarely: a date closer to the last take
 *     than half a rhythm is left out (`rhythmThatCounts`): the old plan's when
 *     that counted every 3 to 6 days, the new one's when both are weekly or
 *     rarer. Whole days; exactly half stays. A skip leaves none out.
 *   - Counted from the last dose, the next one is the new rhythm after it.
 *   - A dose left open is asked for once: at its new time on the same day, on
 *     the first date of a weekly plan nearby, else at once.
 *
 * The journey then goes on for three doses of the new plan. Each day everything
 * that asks for a dose is read, and what is due is taken: never two at once,
 * none that was taken, none missing. DOSE_GRID=full plays every journey.
 */
import { appendFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { POST as pagePOST } from "@/app/api/medications/[id]/intake/route";

import { callRoute } from "../kit/call-route";
import {
  at,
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

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
});

const EARLY_LATER = "early and entered later";

const FULL = process.env.DOSE_GRID === "full";
/**
 * A change in between, as after a wrong tap. It makes no difference but for
 * these: the evening dose of two a day is gone with it, a dose left open stays
 * at its old time until it is taken, and one skipped is asked for once more.
 */
const DETOUR = process.env.GRID_DETOUR === "yes";
/**
 * Another time of the same day first: what was taken stays taken. Put right
 * within minutes it ends as the one change would have, whether or not
 * ("today, opened") the list was opened in between.
 */
const TODAY_FIRST = /^today/.test(process.env.GRID_DETOUR ?? "");
const IS_OPENED = process.env.GRID_DETOUR === "today, opened";

/** The dose before was missed: the one taken is open since then. */
const MISSED_BEFORE = process.env.GRID_START === "missed";

/** 8 July 2026 is a Wednesday; the last dose of every old plan is due then. */
const DUE = 8;
const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const weekdayOf = (day: number) => WEEKDAYS[(day + 2) % 7]!;
const OTHER = "22:15";

const asNeeded: Plan = { times: ["08:00"], asNeeded: true };

/** The plans at a time of day; `rhythm` is the days between two doses. */
const PLANS: Record<string, { rhythm: number; of: (time: string) => Plan }> = {
  daily: { rhythm: 1, of: (time) => daily(time) },
  "twice a day": {
    rhythm: 1,
    of: (time) =>
      time === "08:00" ? daily(time, "20:00") : daily("09:00", time),
  },
  "MO,WE,FR": { rhythm: 2, of: (time) => onDays("MO,WE,FR", time) },
  WE: { rhythm: 7, of: (time) => onDays("WE", time) },
  TH: { rhythm: 7, of: (time) => onDays("TH", time) },
  SA: { rhythm: 7, of: (time) => onDays("SA", time) },
  SU: { rhythm: 7, of: (time) => onDays("SU", time) },
  "every 1": { rhythm: 1, of: (time) => fromLast(1, time) },
  "every 2": { rhythm: 2, of: (time) => fromLast(2, time) },
  "every 3": { rhythm: 3, of: (time) => fromLast(3, time) },
  "every 5": { rhythm: 5, of: (time) => fromLast(5, time) },
  "every 7": { rhythm: 7, of: (time) => fromLast(7, time) },
  "every 14": { rhythm: 14, of: (time) => fromLast(14, time) },
  "as needed": { rhythm: 0, of: () => asNeeded },
  "every 28": { rhythm: 28, of: (time) => fromLast(28, time) },
};
const OLD = Object.keys(PLANS).filter(
  (name) => !["TH", "SA", "SU"].includes(name),
);

const STATES = [
  "on time",
  "early",
  "late",
  "entered later",
  "entered later without a name",
  EARLY_LATER,
  "skipped",
  "open",
] as const;
type State = (typeof STATES)[number];

const BESIDE = ["", "a daily one", "one as needed"] as const;

interface World {
  before: string;
  after: string;
  time: string;
  state: State;
  /** Days between the last dose and the change. */
  wait: number;
  /** A second line of the medication, left as it is. */
  beside: (typeof BESIDE)[number];
}

/** One number for a pair of plans; 0 leaves no date out. */
function rhythmThatCounts(before: string, after: string): number {
  const old = PLANS[before]!;
  const next = PLANS[after]!.rhythm;
  if (next < 7) return 0;
  if (old.rhythm >= 7) return next;
  return old.of("08:00").every && old.rhythm >= 3 ? old.rhythm : 0;
}
const pad = (day: number, time: string) => `${day} ${time}`;

/** When the last dose was taken, and the day of the change. */
function timesOf({ before, state, wait }: World) {
  const { rhythm } = PLANS[before]!;
  const taken = state.startsWith("early")
    ? rhythm >= 3
      ? "7 20:00"
      : "8 05:00"
    : state === "late"
      ? rhythm >= 5
        ? "10 11:00"
        : "8 11:00"
      : "8 08:10";
  const changedOn = (taken === "10 11:00" ? 10 : DUE) + wait;
  return { taken, takenOn: Number(taken.split(" ")[0]), changedOn };
}

/** The first three doses asked for after the change; "now" is overdue then. */
function expectedDoses(world: World): string[] {
  const { before, after, time, state } = world;
  const { takenOn, changedOn } = timesOf(world);
  const old = PLANS[before]!;
  const next = PLANS[after]!;
  const plan = next.of(time);
  if (plan.asNeeded) return [];
  const change = at(pad(changedOn, "11:40"));
  const out: string[] = [];
  const isOver = state !== "open";

  if (plan.every) {
    const n = plan.every;
    const isCounted = Boolean(old.of("08:00").every);
    const before8 = before === "twice a day" ? 7 : DUE - old.rhythm;
    let due: number;
    if (state === "skipped") {
      // From the last take on, never again on the day of the skip.
      for (due = before8 + n; due <= DUE;) due += n;
    } else if (isOver) {
      const isForTheNextDay = takenOn < DUE && takenOn + n <= DUE;
      due = (isForTheNextDay ? DUE : takenOn) + n;
    } else if (before === "twice a day" && !DETOUR) {
      due = before8 + n;
    } else {
      // Counted before, it is due at its new time of that day; of fixed days, it
      // is asked for at its old time until the new plan's own is due.
      const isMoved = isCounted && !DETOUR;
      due = isMoved ? DUE : DUE - 1;
      if (!isMoved || at(pad(due, time)) <= change) {
        out.push("now");
        due = changedOn + n;
      }
    }
    // Overdue by the new rhythm: at its next time of day.
    if (due < changedOn) due = changedOn;
    if (due === changedOn && at(pad(due, time)) <= change) due += 1;
    for (; out.length < 3; due += n) out.push(pad(due, time));
    return out;
  }

  const slots: Array<{ day: number; time: string }> = [];
  for (let day = changedOn; day < changedOn + 30; day++) {
    if (plan.days && !plan.days.split(",").includes(weekdayOf(day))) continue;
    for (const clock of plan.times) slots.push({ day, time: clock });
  }
  const isSameDay = changedOn === DUE;
  const hasToday = slots[0]!.day === DUE;
  const counts = rhythmThatCounts(before, after);
  const isPast = (slot: (typeof slots)[number]) =>
    at(pad(slot.day, slot.time)) <= change;
  // Two a day and the other way round: the morning's dose is the morning's.
  const evening =
    before === "twice a day" && plan.times.length === 1 && !DETOUR;
  const ahead = slots.filter((slot) => !isPast(slot));
  let rest = ahead;
  // The time of today picked first was a dose of its own, and has passed now.
  const isOpenSince =
    TODAY_FIRST &&
    before !== "as needed" &&
    plan.times.length === 1 &&
    slots[0]!.day === changedOn &&
    isPast(slots[0]!) &&
    changedOn > DUE &&
    changedOn - takenOn >= rhythmThatCounts(before, "WE") / 2;
  if (isOpenSince) out.push("now");
  if (before === "as needed") {
    // On chosen weekdays, what was taken the same day is the dose of that day.
    if (plan.days) rest = ahead.filter(({ day }) => day !== DUE);
  } else if (isOver) {
    const isTaken = state !== "skipped";
    rest = ahead.filter(({ day, time: clock }) => {
      // Counted from the last dose, a take has no other day than its own,
      // unless it is entered later by the name of the dose.
      const isItsDay =
        day === (isTaken ? takenOn : DUE) ||
        (day === DUE &&
          !(isTaken && old.of("08:00").every && state !== EARLY_LATER));
      if (
        isItsDay &&
        !evening &&
        (isTaken || !DETOUR) &&
        (plan.times.length === 1 || clock === "09:00")
      ) {
        return false;
      }
      return !(isTaken && day - takenOn < counts / 2);
    });
  } else if (
    before !== "WE" &&
    old.rhythm >= 7 &&
    !isSameDay &&
    after === "daily"
  ) {
    // Overdue since yesterday, it is today's dose of the daily plan.
  } else if (isSameDay && hasToday && !evening) {
    if (isPast(slots[0]!)) out.push("now");
  } else if (ahead[0]!.day - DUE >= counts / 2 && !evening) {
    out.push("now");
  }
  return [...out, ...rest.map((s) => pad(s.day, s.time))].slice(0, 3);
}

/** Every dose due at `when` that something asks for. */
async function dueAt(j: Journey, when: string): Promise<string[]> {
  const { today, slots, lockScreen, reminders, list, card } =
    await j.asked(when);
  const all = [...today, ...slots, ...lockScreen, ...reminders, list, card];
  return [...new Set(all)].filter(
    (dose) => /^\d/.test(dose) && !dose.endsWith(OTHER) && at(dose) <= at(when),
  );
}

async function enterLater(
  j: Journey,
  when: string,
  taken: string,
  named?: string,
) {
  vi.setSystemTime(at(when));
  const { status } = await callRoute(pagePOST, {
    method: "POST",
    route: "/api/medications/{id}/intake",
    params: { id: j.medicationId },
    auth: j.auth,
    body: {
      takenAt: at(taken).toISOString(),
      skipped: false,
      ...(named && { scheduledFor: at(named).toISOString() }),
    },
  });
  expect(status).toBeLessThan(300);
}

/** What was asked for and taken, in the words of {@link expectedDoses}. */
async function journey(world: World): Promise<string[]> {
  const { before, after, time, state, beside } = world;
  const { taken, changedOn } = timesOf(world);
  const old = PLANS[before]!;
  const plan = PLANS[after]!.of(time);
  const hasDaily = beside === "a daily one";
  const second = !beside ? [] : [hasDaily ? daily(OTHER) : asNeeded];
  const previous = DUE - old.rhythm;
  const earlier =
    old.rhythm > 0 && !MISSED_BEFORE ? [pad(previous, "08:00")] : [];
  if (before === "twice a day" && !MISSED_BEFORE) earlier.push("7 20:00");
  const j = await start(
    [old.of("08:00"), ...second],
    [...earlier, ...(hasDaily && !MISSED_BEFORE ? run(1, 7) : [])],
    // Added with the dose before the last one.
    previous < 1 ? pad(previous, "00:00") : undefined,
  );
  await prisma.session.updateMany({ data: { expiresAt: at("200 00:00") } });
  // The days between, when the reminder writes its rows.
  const isEntered = state.includes("entered");
  if (state === "skipped") await j.skip("8 08:10", "8 08:00");
  else if (state !== "open" && !isEntered) {
    await j.take("page", taken, before === "as needed" ? undefined : "8 08:00");
  } else await j.asked("8 08:10");
  const other = async (day: number) => {
    if (hasDaily) await j.take("page", pad(day, "22:20"), pad(day, OTHER));
  };
  for (let day = DUE; day < changedOn; day++) await other(day);
  // The wrong weekday first, put right ten minutes later.
  if (DETOUR) {
    const wrong = onDays(weekdayOf(changedOn + 4), "08:00");
    await j.change(pad(changedOn, "11:30"), [wrong, ...second]);
  }
  if (TODAY_FIRST) {
    const wrong = onDays(weekdayOf(changedOn), "20:00");
    await j.change(pad(changedOn, "11:30"), [wrong, ...second]);
    if (IS_OPENED) await j.asked(pad(changedOn, "11:35"));
  }
  await j.change(pad(changedOn, "11:40"), [plan, ...second]);
  if (isEntered) {
    const named = state.endsWith("without a name") ? undefined : "8 08:00";
    await enterLater(j, pad(changedOn, "11:42"), taken, named);
  }

  const expected = expectedDoses(world);
  const out: string[] = [];
  const takeDue = async (when: string, label: (dose: string) => string) => {
    const due = await dueAt(j, when);
    if (due.length === 0) return;
    out.push(due.map(label).join(" and "));
    await j.take("page", when, due.at(-1));
  };
  await takeDue(pad(changedOn, "11:45"), () => "now");
  const lastDay = Math.max(
    changedOn + 2,
    ...expected.map((dose) => Number(dose.split(" ")[0]) || 0),
  );
  for (let day = changedOn; day <= lastDay && out.length < 3; day++) {
    // Weeks in a minute: the sign-in does not run out, nor the calls allowed.
    await prisma.rateLimit.deleteMany();
    await prisma.session.updateMany({
      data: { createdAt: at(pad(day, "00:00")) },
    });
    for (const clock of plan.times) {
      const when = later(pad(day, clock), 10);
      if (when <= at(pad(changedOn, "11:45"))) continue;
      await takeDue(pad(day, minutesLater(clock)), (dose) => dose);
    }
    await other(day);
  }
  return out.slice(0, 3);
}
const minutesLater = (clock: string) => clock.replace(/:00$/, ":10");
const run = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => pad(from + i, OTHER));

function worldsOf(before: string): World[] {
  const { rhythm } = PLANS[before]!;
  const waits = [
    0,
    ...(rhythm >= 2 ? [1] : []),
    ...(rhythm >= 5 ? [Math.ceil(rhythm / 2)] : []),
  ];
  const states = STATES.filter(
    (state) =>
      (before !== "as needed" || state === "on time") &&
      (!TODAY_FIRST || /^(on time|early|late)$/.test(state)) &&
      // Skipped or open, the one missed before is the next asked for.
      (!MISSED_BEFORE || !/^(skipped|open)$/.test(state)),
  );
  return Object.keys(PLANS).flatMap((after) =>
    [
      "18:00",
      ...(rhythm >= 5 && PLANS[after]!.rhythm >= 5 ? ["08:00"] : []),
    ].flatMap((time) =>
      states.flatMap((state) =>
        waits
          // Left open it is over after hours, or a second one is due.
          .filter(
            (wait) =>
              wait === 0 ||
              !/open|entered/.test(state) ||
              (rhythm >= 7 && wait === 1),
          )
          .flatMap((wait) =>
            BESIDE.filter(
              // Of two taken as needed nobody knows which one a take was for.
              (beside) => before !== beside.replace(/^one /, ""),
            ).map((beside) => ({
              before,
              after,
              time,
              state,
              wait,
              beside,
            })),
          ),
      ),
    ),
  );
}

const nameOf = (w: World) =>
  `${w.before} > ${w.after} ${w.time} | ${w.state} | ${w.wait} days later${w.beside ? ` | beside ${w.beside}` : ""}`;

const PART = process.env.GRID_PLANS?.split(",").map(Number);
const MATCH = new RegExp(process.env.GRID_MATCH ?? "");
/** "13/3": every thirteenth world, from the third on. A few without FULL. */
const [STEP = FULL ? 1 : 229, FIRST = FULL ? 0 : 101] =
  process.env.GRID_STEP?.split("/").map(Number) ?? [];
/** Where a run over several machines notes what it played. */
const OUT = process.env.GRID_OUT;
const CHOSEN = OLD.filter((_, i) => !PART || PART.includes(i));
describe("every plan to every plan", () => {
  it.each(CHOSEN)("from %s", { timeout: 3_000_000 }, async (before) => {
    const wrong: string[] = [];
    let played = 0;
    for (const [i, world] of worldsOf(before).entries()) {
      if (i % STEP !== FIRST || !MATCH.test(nameOf(world))) continue;
      played++;
      await truncateAllTables(prisma);
      const expected = expectedDoses(world).join(", ");
      let got: string;
      try {
        got = (await journey(world)).join(", ");
      } catch (error) {
        got = `failed: ${String(error).split("\n")[0]}`;
      }
      if (got !== expected) {
        wrong.push(`${nameOf(world)} || rule: ${expected} || is: ${got}`);
      }
    }
    if (OUT) {
      const of = worldsOf(before).length;
      appendFileSync(
        OUT,
        `${JSON.stringify({ before, first: FIRST, played, of, wrong })}\n`,
      );
    }
    expect(wrong.join("\n")).toBe("");
  });
});
