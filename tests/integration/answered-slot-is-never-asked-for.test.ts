/**
 * A slot that holds a take or a skip is asked for by nothing: the list, the
 * card, Today, the dashboard, the lock screen, the slots of the apps, the
 * reminders and the history, however close the dose before it was and whatever
 * plan follows. Both ends: the next dose is asked for, on its own slot.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PUT as eventPUT } from "@/app/api/medications/[id]/intake/[eventId]/route";
import { POST as pagePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as rowPOST } from "@/app/api/medications/intake/route";

import { callRoute } from "../kit/call-route";
import {
  at,
  clockOf,
  daily,
  fromLast,
  onDays,
  start,
  type Journey,
  type Plan,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});

/** Every dose any surface asks for at `when`. */
async function askedAnywhere(j: Journey, when: string): Promise<Set<string>> {
  const { today, slots, lockScreen, reminders, ...one } = await j.asked(when);
  return new Set([
    ...today,
    ...slots,
    ...lockScreen,
    ...reminders,
    ...Object.values(one),
  ]);
}

/** What the history makes of the dose of `slot`. */
async function stateOf(j: Journey, when: string, slot: string) {
  const { rows } = await j.history(when);
  const row = rows.find(
    ({ intake, at: shown }) =>
      clockOf(intake ? intake.scheduledFor : shown) === slot,
  );
  return row?.status;
}

describe("every day from the last dose, due after midnight", () => {
  it.each([
    ["8 22:32", "alone", false],
    ["8 23:47", "alone", false],
    ["8 22:32", "beside a daily one", true],
    ["8 23:47", "beside a daily one", true],
  ])("taken early at %s, %s", async (taken, _, beside) => {
    const j = await start(
      [fromLast(1, "00:45"), ...(beside ? [daily("01:15")] : [])],
      ["6 00:45", ...(beside ? ["6 01:15", "7 01:15", "8 01:15"] : [])],
    );
    await j.take("page", "7 00:48", "7 00:45");
    await j.take("page", "8 21:30", "8 00:45");
    expect((await j.take("page", taken, "9 00:45")).stored).toBe("9 00:45");
    for (const when of ["8 23:49", "9 00:17", "9 00:50", "9 12:00"]) {
      const asked = await askedAnywhere(j, when);
      expect([when, asked.has("9 00:45")]).toEqual([when, false]);
    }
    const next = await j.asked("10 00:50");
    expect(next).toMatchObject({ list: "10 00:45", card: "10 00:45" });
    expect(next.today).toContain("10 00:45");
    expect(next.reminders).toContain("10 00:45");
  });

  it("taken early and then changed to another time", async () => {
    const j = await start([fromLast(1, "00:45")], ["6 00:45", "7 00:45"]);
    await j.take("page", "8 21:30", "8 00:45");
    await j.take("page", "8 22:32", "9 00:45");
    await j.change("9 09:00", [fromLast(1, "01:30")]);
    for (const when of ["9 09:01", "9 20:00"]) {
      const asked = await askedAnywhere(j, when);
      expect([...asked].filter((dose) => dose.startsWith("9 "))).toEqual([]);
    }
    expect((await j.asked("10 01:35")).reminders).toEqual(["10 01:30"]);
  });
});

describe("a daily dose, then the plan is changed", () => {
  const worlds: Array<[string, Plan, string[]]> = [
    [
      "to three days a week in the morning",
      onDays("MO,WE,FR", "06:00"),
      ["13 06:00"],
    ],
    ["to two days a week", onDays("MO,TH", "09:00"), ["13 09:00"]],
    [
      "to working days",
      onDays("MO,TU,WE,TH,FR", "07:00"),
      ["13 07:00", "14 07:00"],
    ],
    ["to every second day", fromLast(2, "06:00"), ["14 06:00"]],
  ];
  const answers: Array<[string, (j: Journey) => Promise<unknown>]> = [
    ["on time", (j) => j.take("page", "12 18:05", "12 18:00")],
    ["late", (j) => j.take("page", "12 20:14", "12 18:00")],
    ["late by the phone", (j) => j.take("batch", "12 20:14", "12 18:00")],
    ["late without a name", (j) => j.take("page", "12 20:14")],
    ["early", (j) => j.take("page", "12 16:10", "12 18:00")],
  ];
  const before: Array<[string, string[]]> = [
    ["once a day", ["18:00"]],
    ["twice a day", ["12:00", "18:00"]],
    ["four times a day", ["06:00", "12:00", "18:00", "23:00"]],
  ];
  for (const [to, plan, due] of worlds) {
    for (const [how, answer] of answers) {
      it.each(before)(`${to}, taken ${how}, %s`, async (_, times) => {
        const earlier = [10, 11, 12].flatMap((day) =>
          times.map((time) => `${day} ${time}`),
        );
        const j = await start(
          [daily(...times)],
          earlier.filter((slot) => at(slot) < at("12 18:00")),
        );
        await answer(j);
        await j.change("12 20:29", [plan]);
        for (const when of ["12 20:31", "13 00:10", "13 05:50", "13 09:30"]) {
          const asked = await askedAnywhere(j, when);
          expect([when, asked.has("12 18:00")]).toEqual([when, false]);
          expect(await stateOf(j, when, "12 18:00")).toMatch(/^taken/);
        }
        for (const slot of due) {
          const day = slot.split(" ")[0]!;
          const soon = `${day} 05:50`;
          const then = clockOf(new Date(+at(slot) + 5 * 60_000));
          expect((await j.asked(soon)).today).toEqual([slot]);
          const asked = await j.asked(then);
          expect(asked).toMatchObject({
            list: slot,
            card: slot,
            today: [slot],
            lockScreen: [slot],
            reminders: [slot],
          });
          expect((await j.take("page", then, slot)).stored).toBe(slot);
        }
      });
    }
  }
});

it("a dose named far ahead is none that was skipped just before", async () => {
  const j = await start(
    [daily("08:00", "20:00")],
    ["9 08:00", "9 20:00", "10 08:00"],
  );
  await j.skip("10 22:55", "10 20:00");
  const early = await j.take("page", "10 23:00", "11 08:00");
  expect(early).toEqual({ stored: "10 23:00", alreadyTaken: false });
  expect(await stateOf(j, "10 23:05", "10 20:00")).toBe("skipped");
  expect((await j.asked("11 08:05")).today).toContain("11 08:00");
});

it("a dose ticked on its row is the one named seven hours later", async () => {
  const j = await start([fromLast(2, "11:45")], ["6 11:45"]);
  await j.asked("8 11:46");
  const row = await getPrismaClient().medicationIntakeEvent.findFirstOrThrow({
    where: { medicationId: j.medicationId, scheduledFor: at("8 11:45") },
  });
  vi.setSystemTime(at("8 11:50"));
  const ticked = await callRoute(rowPOST, {
    method: "POST",
    route: "/api/medications/intake",
    auth: j.auth,
    body: { intakeId: row.id, status: "taken" },
  });
  expect(ticked.status).toBeLessThan(300);
  vi.setSystemTime(at("8 18:50"));
  const again = await callRoute(pagePOST, {
    method: "POST",
    route: "/api/medications/{id}/intake",
    params: { id: j.medicationId },
    auth: j.auth,
    body: { skipped: false, scheduledFor: at("8 11:45").toISOString() },
  });
  expect(again.data).toMatchObject({ alreadyTaken: true });
  const takes = await getPrismaClient().medicationIntakeEvent.count({
    where: { medicationId: j.medicationId, takenAt: { gt: at("8 00:00") } },
  });
  expect(takes).toBe(1);
});

it("a dose imported after its minute leaves the lock screen", async () => {
  const j = await start(
    [daily("10:30"), daily("12:30")],
    ["6 10:30", "6 12:30", "7 10:30", "7 12:30"],
  );
  expect((await j.asked("8 10:31")).lockScreen).toContain("8 10:30");
  await getPrismaClient().medicationIntakeEvent.create({
    data: {
      userId: j.user.id,
      medicationId: j.medicationId,
      scheduledFor: at("8 11:30"),
      takenAt: at("8 11:30"),
      source: "IMPORT",
    },
  });
  expect((await j.asked("8 12:01")).lockScreen).toEqual(["8 12:30"]);
});

it("an open dose of every day from the last one is reminded all day", async () => {
  const j = await start([fromLast(1, "08:00")], ["7 08:00"]);
  for (const when of ["8 08:05", "8 19:30", "8 20:30", "8 23:30", "9 08:05"]) {
    const { reminders, list } = await j.asked(when);
    expect({ when, reminders, list }).toEqual({
      when,
      reminders: ["8 08:00"],
      list: "8 08:00",
    });
  }
});

describe("the time of a take put right after the plan was changed", () => {
  const evening = onDays("MO,WE,FR", "22:00");
  const worlds: Array<[string, Plan[], Plan[], string[]]> = [
    [
      "from the last dose, beside another",
      [fromLast(4, "07:30"), evening],
      [onDays("MO", "07:30"), evening],
      ["3 22:00", "4 07:30", "6 22:00"],
    ],
    [
      "from fixed days, beside another",
      [onDays("WE", "07:30"), evening],
      [onDays("MO", "07:30"), evening],
      ["1 07:30", "3 22:00", "6 22:00"],
    ],
    [
      "the only one, taken off for the evening",
      [daily("07:30", "22:00")],
      [daily("22:00")],
      ["7 07:30", "7 22:00"],
    ],
  ];
  it.each(worlds)("%s", async (_, before, after, earlier) => {
    const prisma = getPrismaClient();
    const j = await start(before, earlier);
    await j.take("batch", "8 10:55", "8 07:30");
    await j.change("8 11:00", after);
    const event = await prisma.medicationIntakeEvent.findFirstOrThrow({
      where: { medicationId: j.medicationId, takenAt: at("8 10:55") },
    });
    vi.setSystemTime(at("8 16:05"));
    const edited = await callRoute(eventPUT, {
      method: "PUT",
      route: "/api/medications/{id}/intake/{eventId}",
      params: { id: j.medicationId, eventId: event.id },
      auth: j.auth,
      body: { takenAt: at("8 10:52").toISOString() },
    });
    expect(edited.status).toBe(200);
    const row = await prisma.medicationIntakeEvent.findFirstOrThrow({
      where: { medicationId: j.medicationId, takenAt: at("8 10:52") },
    });
    expect(clockOf(row.scheduledFor)).toBe(clockOf(event.scheduledFor));
    const asked = await askedAnywhere(j, "8 22:05");
    expect([...asked].filter((dose) => dose.startsWith("8 "))).toEqual([
      "8 22:00",
    ]);
  });
});

describe("two evening doses close to midnight", () => {
  it.each(["page", "batch"] as const)(
    "the first taken late, %s",
    async (way) => {
      const j = await start(
        [daily("22:30"), daily("00:30")],
        ["6 22:30", "7 00:30", "7 22:30", "8 00:30"],
      );
      expect((await j.take(way, "8 23:30", "8 22:30")).stored).toBe("8 22:30");
      for (const when of ["8 23:35", "9 00:20", "9 00:35"]) {
        const asked = await askedAnywhere(j, when);
        expect([when, asked.has("8 22:30")]).toEqual([when, false]);
      }
      expect(await j.asked("9 00:35")).toMatchObject({
        list: "9 00:30",
        card: "9 00:30",
        reminders: ["9 00:30"],
      });
    },
  );
});

describe("an open dose the change put hours or a day ahead", () => {
  const worlds: Array<[string, Plan, Plan, string[], string]> = [
    [
      "later today, every day",
      daily("08:00"),
      daily("18:00"),
      ["6 08:00", "7 08:00"],
      "8 18:00",
    ],
    [
      "later today, from weekdays to every day",
      onDays("MO,WE,FR", "08:00"),
      daily("18:00"),
      ["3 08:00", "6 08:00"],
      "8 18:00",
    ],
    [
      "later today, from the last dose to every day",
      fromLast(3, "08:00"),
      daily("18:00"),
      ["5 08:00"],
      "8 18:00",
    ],
    [
      "tomorrow, once a week",
      onDays("WE", "08:00"),
      onDays("TH", "18:00"),
      ["1 08:00"],
      "9 18:00",
    ],
  ];
  const ways = [
    ["page", "8 08:00"],
    ["page", undefined],
    ["batch", "8 08:00"],
    ["batch", undefined],
    ["pin", "8 08:00"],
  ] as const;
  it.each(
    worlds.flatMap((world) => ways.map((way) => [...world, ...way] as const)),
  )("%s: %s to %s", async (_, before, after, earlier, due, way, named) => {
    const j = await start([before], [...earlier]);
    await j.asked("8 08:05");
    await j.change("8 11:40", [after]);
    const open = await askedAnywhere(j, "8 11:41");
    expect([...open].filter((d) => /^\d/.test(d) && at(d) <= at(due))).toEqual([
      due,
    ]);
    const { stored } =
      way === "pin"
        ? await j.pin("8 11:45", "8 08:00")
        : await j.take(way, "8 11:45", named);
    expect(stored).toBe(due);
    for (const when of ["8 11:50", "8 18:05", "9 08:05", "9 17:55"]) {
      const asked = await askedAnywhere(j, when);
      expect([when, asked.has(due)]).toEqual([when, false]);
    }
  });
});

describe("a moved dose is answered by one take only", () => {
  const moved = async (earlier: string[], taken?: string) => {
    const j = await start([daily("08:00")], earlier);
    if (taken) await j.take("page", taken, "8 08:00");
    await j.change("8 11:40", [daily("18:00")]);
    return j;
  };
  const before = ["6 08:00", "7 08:00"];

  it.each(["page", "batch"] as const)(
    "the second take is stored beside it, %s",
    async (way) => {
      const j = await moved(before);
      expect(await j.take(way, "8 11:45")).toEqual({
        stored: "8 18:00",
        alreadyTaken: false,
      });
      for (const when of ["8 16:30", "8 21:30"]) {
        expect(await j.take(way, when)).toEqual({
          stored: when,
          alreadyTaken: false,
        });
      }
      const asked = await askedAnywhere(j, "8 21:35");
      expect(asked.has("8 18:00")).toBe(false);
      expect((await j.asked("9 18:05")).reminders).toEqual(["9 18:00"]);
    },
  );

  it.each(["page", "batch"] as const)(
    "the days after are as without a change, %s",
    async (way) => {
      const never = await start([daily("18:00")], ["7 18:00", "8 18:00"]);
      const plain = await never.take(way, "9 11:45");
      await truncateAllTables(getPrismaClient());
      for (const first of ["8 11:45", undefined]) {
        const j = await moved(before);
        if (first) await j.take(way, first);
        expect(await j.take(way, "9 11:45")).toEqual(plain);
        expect((await j.asked("9 18:05")).reminders).toEqual(["9 18:00"]);
        await truncateAllTables(getPrismaClient());
      }
      expect(plain).toEqual({ stored: "9 11:45", alreadyTaken: false });
    },
  );

  it("taken before the change it is not asked for at the new time", async () => {
    const j = await moved(before, "8 08:05");
    for (const when of ["8 11:45", "8 18:05", "8 20:05"]) {
      const asked = await askedAnywhere(j, when);
      expect([when, asked.has("8 18:00")]).toEqual([when, false]);
    }
    expect((await j.take("page", "8 16:00")).stored).toBe("8 16:00");
    expect((await j.asked("9 18:05")).reminders).toEqual(["9 18:00"]);
  });
});
