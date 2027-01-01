/**
 * An injection counted from the last one and a tablet on a fixed weekday, due
 * around the same hour and taken minutes apart. Each take is one dose, on the
 * plan it names; one that names none is the dose whose time has come. None of
 * them is a repeat of the neighbour. Planned for the same minute they are one
 * dose: a minute holds one row.
 *
 * `DOSE_GRID=full` plays every distance; the run without it a part.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import {
  at,
  fromLast,
  later,
  naming,
  onDays,
  start,
  type Journey,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

const INJECTION = "8 14:00";
/** 8 July 2026 is a Wednesday. */
const world = (tablet: string) =>
  start(
    [fromLast(3, "14:00"), onDays("WE", tablet)],
    [`1 ${tablet}`, "2 14:00", "5 14:00"],
  );

const plus = (clock: string, minutes: number) => {
  const [day, time] = clock.split(" ");
  const [hour, minute] = time!.split(":").map(Number);
  const sum = hour! * 60 + minute! + minutes;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${day} ${two(Math.floor(sum / 60))}:${two(sum % 60)}`;
};

type How = "pinned" | "named" | "unnamed" | "batch" | "batch unnamed";
const record = (j: Journey, how: How, when: string, dose: string) => {
  switch (how) {
    case "pinned":
      return j.pin(when, dose);
    case "named":
      return j.take("page", when, dose);
    case "unnamed":
      return j.take("page", when);
    case "batch":
      return j.take("batch", when, dose);
    case "batch unnamed":
      return j.take("batch", when);
  }
};

interface Case {
  tablet: string;
  first: { how: How; at: string; dose: string };
  second: { how: How; at: string; dose: string };
}

/** What is wrong with the case, or null. */
async function faultsOf({ tablet, first, second }: Case) {
  await truncateAllTables(getPrismaClient());
  const j = await world(tablet);
  const faults: string[] = [];
  const isOpen = async (dose: string, when: Date) =>
    naming(await j.asked(when), dose).length > 0;
  const one = await record(j, first.how, first.at, first.dose);
  if (one.stored === null) faults.push("first lost");
  if (!(await isOpen(second.dose, later(first.at, 0.5)))) {
    faults.push("second no longer asked for");
  }
  const two = await record(j, second.how, second.at, second.dose);
  const label = [first, second].map((t) => `${t.how} ${t.dose} at ${t.at}`);
  const report = () =>
    faults.length > 0
      ? `tablet ${tablet}: ${label.join(", ")}: ${faults.join(", ")} (${one.stored}, ${two.stored})`
      : null;
  if (second.how.endsWith("unnamed") && at(second.at) < at(second.dose)) {
    // Nobody is asked for it yet: it is that dose, or that one stays open.
    const stays = await isOpen(second.dose, later(second.at, 1));
    if (two.stored !== second.dose && !stays) faults.push("second silenced");
    return report();
  }
  if (two.stored === null || two.alreadyTaken) faults.push("second lost");
  const after = later(second.at, 1);
  for (const dose of [first.dose, second.dose]) {
    if (await isOpen(dose, after)) faults.push(`${dose} still asked for`);
  }
  // The injection was taken today, and the tablet is a weekly one.
  const { list } = await j.asked(after);
  if (list !== "11 14:00") faults.push(`next is ${list}`);
  return report();
}

async function expectNoFault(cases: Case[]) {
  expect(cases.length).toBeGreaterThan(0);
  const faults: string[] = [];
  for (const c of cases) {
    const fault = await faultsOf(c);
    if (fault) faults.push(fault);
  }
  expect(faults).toEqual([]);
}

const PAIRS: Array<[How, How]> = [
  ["pinned", "named"],
  ["named", "pinned"],
  ["pinned", "unnamed"],
  ["batch", "batch"],
  ["batch", "batch unnamed"],
];

it.each(["page", "batch"] as const)(
  "both due at one minute are one dose, and no take of it is refused: %s",
  async (way) => {
    const j = await world("14:00");
    const first = await j.take(way, "8 14:07", INJECTION);
    expect(first).toMatchObject({ stored: INJECTION });
    for (const again of [
      await j.pin("8 14:09", INJECTION),
      await j.take(way, "8 14:10", INJECTION),
      await j.take(way, "8 14:11"),
    ]) {
      expect(again.alreadyTaken).toBe(true);
    }
    const onRecord = { takenAt: { gte: at("8 00:00") }, deletedAt: null };
    expect(
      await getPrismaClient().medicationIntakeEvent.count({ where: onRecord }),
    ).toBe(1);
    const { list, reminders } = await j.asked("8 14:20");
    expect([list, reminders]).toEqual(["11 14:00", []]);
  },
);

const FULL = process.env.DOSE_GRID === "full";
const TABLETS = FULL
  ? ["13:00", "13:40", "14:20", "15:30"]
  : ["13:00", "13:40", "14:20"];
const APART = FULL ? [1, 6, 60] : [1, 60];

describe.each(TABLETS)(
  "a tablet at %s beside an injection at 14:00",
  (time) => {
    const tablet = `8 ${time}`;
    const firstAt = (due: string) => [
      plus(due, 7),
      ...(FULL
        ? [plus(due, -50), due, due === tablet ? INJECTION : tablet]
        : []),
    ];

    it("the injection first", { timeout: 300_000 }, async () => {
      await expectNoFault(
        firstAt(INJECTION).flatMap((when) =>
          PAIRS.flatMap(([a, b]) =>
            APART.map((apart) => ({
              tablet: time,
              first: { how: a, at: when, dose: INJECTION },
              second: { how: b, at: plus(when, apart), dose: tablet },
            })),
          ),
        ),
      );
    });

    it("the tablet first", { timeout: 300_000 }, async () => {
      await expectNoFault(
        firstAt(tablet).flatMap((when) =>
          PAIRS.flatMap(([a, b]) =>
            APART.map((apart) => ({
              tablet: time,
              first: { how: a, at: when, dose: tablet },
              second: { how: b, at: plus(when, apart), dose: INJECTION },
            })),
          ),
        ),
      );
    });
  },
);
