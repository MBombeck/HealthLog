/**
 * A name finds its dose after a change of the plan or its time, and a take
 * belongs to the plan of its own time. The change used to lose both: the weekly
 * injection of Wednesday was asked for again on Friday, a dose taken from the
 * list was filed on one skipped days ago, and one skipped came back the day
 * after.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { announced } = vi.hoisted(() => ({ announced: [] as DoseEvent[] }));
vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));
vi.mock(
  "@/lib/notifications/medication-intake-recorded",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    announceRecorded: async ({ events }: { events: readonly DoseEvent[] }) => {
      announced.push(...events);
    },
  }),
);

import { PUT as eventPUT } from "@/app/api/medications/[id]/intake/[eventId]/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import {
  intakeRecordedEventOf,
  type DoseEvent,
} from "@/lib/notifications/medication-intake-recorded";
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
  type Journey,
  type Plan,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
  announced.length = 0;
});

const open = async (j: Journey, when: string) => {
  const { list, today, reminders } = await j.asked(when);
  return { list, today, reminders };
};
const post = async (j: Journey, when: string, body: object) => {
  vi.setSystemTime(at(when));
  const { status } = await callRoute(intakePOST, {
    method: "POST",
    route: "/api/medications/{id}/intake",
    params: { id: j.medicationId },
    auth: j.auth,
    body,
  });
  expect(status).toBeLessThan(300);
};

describe("a dose once a week, taken, and the plan put on another day", () => {
  // 8 July 2026 is a Wednesday, 10 July a Friday.
  const weekly = fromLast(7, "08:00");
  it.each<{
    name: string;
    before: Plan[];
    earlier: string[];
    take: [when: string, named?: string];
    change: [when: string, plan: Plan, ...rest: Plan[]];
    never: string;
    next: string;
  }>([
    {
      name: "on time",
      before: [weekly],
      earlier: ["1 08:00"],
      take: ["8 08:10", "8 08:00"],
      change: ["8 11:40", onDays("FR", "18:00")],
      never: "10 18:00",
      next: "17 18:00",
    },
    {
      name: "the evening before",
      before: [weekly],
      earlier: ["1 08:00"],
      take: ["7 20:00", "8 08:00"],
      change: ["8 11:40", onDays("FR", "18:00")],
      never: "10 18:00",
      next: "17 18:00",
    },
    {
      name: "beside a plan on Wednesdays",
      before: [onDays("WE", "08:00"), fromLast(7, "18:00")],
      earlier: ["1 08:00", "1 18:00", "8 08:00"],
      take: ["8 22:25", "8 18:00"],
      change: ["9 22:25", onDays("FR", "12:00"), onDays("WE", "08:00")],
      never: "10 12:00",
      next: "15 08:00",
    },
    {
      name: "on no planned time",
      before: [fromLast(7, "09:00")],
      earlier: ["1 09:00"],
      take: ["9 18:10"],
      change: ["9 20:00", onDays("FR", "08:00")],
      never: "10 08:00",
      next: "17 08:00",
    },
    {
      name: "two days late, after midnight",
      before: [fromLast(14, "08:00")],
      earlier: [],
      take: ["10 01:10", "8 08:00"],
      change: ["10 11:40", onDays("SU", "12:00")],
      never: "12 12:00",
      next: "19 12:00",
    },
  ])("$name", async ({ before, earlier, take, change, never, next }) => {
    const j = await start(before, earlier, earlier[0] ? undefined : "-6 00:00");
    await j.take("batch", ...take);
    const [changedAt, ...plans] = change;
    await j.change(changedAt, plans);
    const day = Number(never.split(" ")[0]);
    for (const when of [changedAt, `${day} 12:10`, `${day} 18:10`]) {
      const asked = await open(j, when);
      expect(asked.list, when).toBe(next);
      expect([...asked.today, ...asked.reminders], when).not.toContain(never);
    }
  });
});

describe("a dose entered after the change", () => {
  it.each(["8 08:00", undefined])(
    "is the one taken before it, named %s",
    async (named) => {
      const j = await start(
        [fromLast(2, "08:00"), daily("22:15")],
        ["6 08:00", ...run("22:15", 1, 7)],
      );
      await j.asked("8 08:10");
      await j.change("8 11:40", [fromLast(5, "18:00"), daily("22:15")]);
      await post(j, "8 11:42", {
        takenAt: at("8 08:10").toISOString(),
        skipped: false,
        ...(named && { scheduledFor: at(named).toISOString() }),
      });
      expect((await open(j, "8 18:10")).today).toEqual(["8 22:15"]);
      await j.take("page", "8 22:20", "8 22:15");
      expect((await open(j, "13 18:10")).today).toContain("13 18:00");
    },
  );
});

describe("a dose skipped before the change", () => {
  it.each([
    [2, "10 18:00"],
    [3, "9 18:00"],
  ])("is not asked for the day after, every %i days", async (every, next) => {
    const j = await start([fromLast(2, "08:00")], ["6 08:00"]);
    await j.skip("8 08:10", "8 08:00");
    await j.change("8 11:40", [fromLast(every, "18:00")]);
    for (const when of ["8 18:10", "9 08:10"]) {
      expect(await open(j, when), when).toEqual({
        list: next,
        today: when.startsWith(next.split(" ")[0]!) ? [next] : [],
        reminders: [],
      });
    }
  });
});

describe("a dose named by its new time", () => {
  it.each(["page", "batch"] as const)(
    "is filed on it, not on the one skipped before, from the %s",
    async (way) => {
      const j = await start([fromLast(3, "09:00")], ["2 09:00"]);
      await j.skip("5 09:20", "5 09:00");
      await j.asked("8 12:00");
      await j.change("8 13:10", [fromLast(3, "08:00")]);
      expect((await open(j, "8 13:12")).list).toBe("8 08:00");
      expect(await j.take(way, "8 13:15", "8 08:00")).toEqual({
        stored: "8 08:00",
        alreadyTaken: false,
      });
      expect(await open(j, "8 13:20")).toEqual({
        list: "11 08:00",
        today: [],
        reminders: [],
      });
    },
  );

  it("is stored once, whichever device names it again", async () => {
    const j = await start([fromLast(7, "00:30")], ["1 00:30"]);
    await j.change("8 12:00", [fromLast(7, "01:30")]);
    expect((await j.take("page", "9 17:17", "8 01:30")).stored).toBe("8 01:30");
    expect((await j.take("batch", "9 17:30", "8 01:30")).alreadyTaken).toBe(
      true,
    );
  });
});

describe("a plan counted from the last dose, begun beside another one", () => {
  it.each([
    ["two times a day", daily("08:00", "20:00"), ["7 08:00", "7 20:00"]],
    [
      "as needed",
      { times: ["08:00"], asNeeded: true } satisfies Plan,
      [] as string[],
    ],
  ])("counts from this morning's: %s", async (_, before, earlier) => {
    const j = await start(
      [before, daily("22:15")],
      [...earlier, ...run("22:15", 1, 7)],
    );
    await j.take("page", "8 08:10");
    await j.change("8 11:40", [fromLast(7, "18:00"), daily("22:15")]);
    expect((await open(j, "8 18:10")).today).toEqual(["8 22:15"]);
    expect((await j.asked("14 18:10")).today).not.toContain("14 18:00");
    expect((await j.asked("15 18:10")).today).toContain("15 18:00");
  });
});

describe("a skip that names no dose", () => {
  const plans = [fromLast(4, "07:30"), onDays("MO,WE,FR", "22:00")];
  const told = async (userId: string) => {
    const sent = [];
    for (const event of announced.splice(0)) {
      sent.push(await intakeRecordedEventOf(userId, event));
    }
    return sent.map((push) => push && clockOf(push.slotInstant));
  };

  it("does not stand on a take, and tells the devices nothing", async () => {
    const j = await start(plans, ["3 07:30", "6 22:00"]);
    await j.take("page", "7 22:25", "7 07:30");
    expect(await told(j.user.id)).toEqual(["7 07:30"]);
    await post(j, "7 23:25", { skipped: true });
    const skip = await prisma.medicationIntakeEvent.findFirstOrThrow({
      where: { skipped: true },
    });
    expect(clockOf(skip.scheduledFor)).toBe("7 23:25");
    expect(await told(j.user.id)).toEqual([null]);
    expect((await open(j, "8 22:10")).today).toEqual(["8 22:00"]);
  });

  it("names the dose of its window", async () => {
    const j = await start(plans, ["3 07:30", "6 22:00", "7 07:30"]);
    await post(j, "8 22:10", { skipped: true });
    expect(await told(j.user.id)).toEqual(["8 22:00"]);
  });
});

describe("two changes in a row", () => {
  // 9 July 2026 is a Thursday.
  it.each([
    ["alone", [] as Plan[]],
    ["beside another plan", [onDays("WE", "08:00")]],
  ])(
    "the second knows the dose taken before the first, %s",
    async (_, rest) => {
      const j = await start(
        [fromLast(7, "09:00"), ...rest],
        ["2 09:00", ...(rest.length > 0 ? ["1 08:00", "8 08:00"] : [])],
      );
      await j.take("page", "9 09:10", "9 09:00");
      await j.change("9 09:55", [onDays("MO", "09:00"), ...rest]);
      await j.change("9 11:25", [onDays("FR", "20:30"), ...rest]);
      const asked = await open(j, "10 20:40");
      expect([asked.list, ...asked.today, ...asked.reminders]).not.toContain(
        "10 20:30",
      );
      expect((await open(j, "17 20:40")).today).toContain("17 20:30");
    },
  );

  it.each([fromLast(7, "08:00"), fromLast(14, "08:00"), onDays("WE", "08:00")])(
    "a dose taken between the two is not asked for again (%j)",
    async (old) => {
      const j = await start([old], ["1 08:00"]);
      if (old.every !== 14) await j.take("page", "8 08:03", "8 08:00");
      await j.asked("15 08:30");
      await j.change("15 11:40", [onDays("MO", "08:00")]);
      await j.take("page", "15 12:05", "15 08:00");
      await j.change("15 12:30", [onDays("FR", "08:00")]);
      expect(await open(j, "15 12:50")).toMatchObject({ today: [] });
      expect((await open(j, "17 08:10")).list).toBe("24 08:00");
    },
  );

  // The wrong weekday first, put right ten minutes later.
  const detour = onDays("SU", "08:00");

  it.each([
    [fromLast(7, "08:00"), daily("18:00"), "8 18:10", "8 18:00"],
    [fromLast(7, "08:00"), onDays("TH", "18:00"), "9 18:10", "9 18:00"],
    [fromLast(2, "08:00"), onDays("MO,WE,FR", "18:00"), "8 18:10", "8 18:00"],
    [onDays("WE", "08:00"), onDays("FR", "08:00"), "10 08:10", "10 08:00"],
  ])(
    "a dose left open is asked for once (%j > %j)",
    async (old, plan, t, at) => {
      const j = await start([old], [old.every === 2 ? "6 08:00" : "1 08:00"]);
      await j.asked("8 08:30");
      await j.change("8 11:30", [detour]);
      await j.change("8 11:40", [plan]);
      await j.take("page", "8 12:05", "8 08:00");
      expect((await open(j, t)).today).not.toContain(at);
      expect((await open(j, t)).list).not.toBe(at);
    },
  );

  it.each([
    [fromLast(7, "08:00"), daily("18:00"), "8 18:10", "8 18:00"],
    [fromLast(7, "08:00"), onDays("TH", "18:00"), "9 18:10", "9 18:00"],
    [onDays("WE", "08:00"), onDays("FR", "08:00"), "10 08:10", "10 08:00"],
  ])("nor is one entered after both (%j > %j)", async (old, plan, t, asked) => {
    for (const name of ["8 08:00", undefined]) {
      await truncateAllTables(getPrismaClient());
      const j = await start([old], ["1 08:00"]);
      await j.change("8 11:30", [detour]);
      await j.change("8 11:40", [plan]);
      await post(j, "8 12:05", {
        takenAt: at("8 08:10").toISOString(),
        skipped: false,
        ...(name && { scheduledFor: at(name).toISOString() }),
      });
      expect((await open(j, t)).list, name).not.toBe(asked);
    }
  });

  it("nor is one taken before a plan counted from the last dose", async () => {
    const j = await start([onDays("WE", "08:00")], ["1 08:00"]);
    await j.take("page", "8 08:10", "8 08:00");
    await j.change("8 11:40", [fromLast(28, "08:00")]);
    await j.change("8 12:30", [onDays("TH", "18:00")]);
    expect((await open(j, "8 12:50")).today).toEqual([]);
    expect((await open(j, "9 18:10")).list).toBe("16 18:00");
  });

  it.each([
    [fromLast(7, "08:00"), fromLast(7, "18:00"), "9 11:45", "16 18:00"],
    [fromLast(5, "08:00"), fromLast(7, "18:00"), "8 11:45", "15 18:00"],
  ])(
    "nor is one left open, beside another plan (%j > %j)",
    async (old, plan, when, next) => {
      const rest = daily("22:15");
      const day = when.split(" ")[0]!;
      const j = await start(
        [old, rest],
        [`${8 - old.every!} 08:00`, ...run("22:15", 1, Number(day) - 1)],
      );
      await j.asked("8 08:30");
      await j.change(`${day} 11:30`, [detour, rest]);
      await j.change(`${day} 11:40`, [plan, rest]);
      await j.take("page", when, "8 08:00");
      const [nextDay] = next.split(" ");
      for (let d = Number(day); d < Number(nextDay); d++) {
        expect((await open(j, `${d} 18:10`)).today).not.toContain(`${d} 18:00`);
        await j.take("page", `${d} 22:20`, `${d} 22:15`);
      }
      expect((await open(j, `${nextDay} 18:10`)).today).toContain(next);
    },
  );

  it.each([[[]], [[daily("22:15")]]])(
    "nor is one taken by its old name before a third change, beside %j",
    async (rest) => {
      const j = await start(
        [fromLast(10, "04:30"), ...rest],
        ["0 04:30", ...(rest.length > 0 ? run("22:15", 1, 9) : [])],
      );
      await j.asked("10 05:00");
      await j.change("10 10:30", [onDays("TU", "04:30"), ...rest]);
      await j.change("10 12:00", [fromLast(28, "08:00"), ...rest]);
      await j.take("page", "10 12:01", "10 04:30");
      await j.change("10 12:02", [onDays("TH", "08:00"), ...rest]);
      const asked = await j.asked("10 12:10");
      expect(naming(asked, "10 04:30")).toEqual([]);
    },
  );

  it.each([
    [onDays("TH", "18:00"), daily("06:00"), run("06:00", 1, 8)],
    [fromLast(7, "18:00"), daily("06:00"), run("06:00", 1, 8)],
    [fromLast(3, "12:00"), daily("06:00"), run("06:00", 1, 8)],
    [onDays("TH", "18:00"), fromLast(7, "22:00"), ["4 22:00"]],
    [fromLast(7, "18:00"), fromLast(7, "22:00"), ["4 22:00"]],
    [fromLast(3, "12:00"), fromLast(7, "22:00"), ["4 22:00"]],
  ])(
    "nor is one taken by its old name between two changes (%j beside %j)",
    async (plan, rest, before) => {
      const j = await start(
        [fromLast(7, "08:00"), rest],
        ["1 08:00", ...before],
      );
      await j.asked("8 08:10");
      await j.change("8 11:40", [onDays("SU", "12:00"), rest]);
      await j.take("page", "8 12:05", "8 08:00");
      await j.change("8 12:30", [plan, rest]);
      for (const when of ["8 18:10", "9 18:10"]) {
        const asked = await j.asked(when);
        for (const dose of ["8 08:00", "8 18:00", "9 12:00", "9 18:00"]) {
          expect(naming(asked, dose)).toEqual([]);
        }
      }
    },
  );

  it("one taken early and entered later leaves out no date of its own", async () => {
    const j = await start([fromLast(3, "08:00")], ["5 08:00"]);
    await j.asked("8 08:10");
    await j.change("8 11:30", [detour]);
    await j.change("8 11:40", [onDays("TH", "18:00")]);
    vi.setSystemTime(at("8 11:42"));
    await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id: j.medicationId },
      auth: j.auth,
      body: {
        takenAt: at("7 20:00").toISOString(),
        scheduledFor: at("8 08:00").toISOString(),
        skipped: false,
      },
    });
    expect((await open(j, "9 18:10")).list).toBe("9 18:00");
  });

  it.each([fromLast(7, "18:00"), fromLast(3, "12:00"), onDays("TH", "18:00")])(
    "nor is one put ahead by the first change, beside another plan (%j)",
    async (plan) => {
      const rest = daily("06:00");
      const j = await start(
        [rest, fromLast(7, "08:00")],
        ["1 08:00", ...run("06:00", 1, 8)],
      );
      await j.take("page", "8 08:10", "8 08:00");
      await j.change("8 11:40", [rest, onDays("WE", "20:00")]);
      await j.change("8 12:30", [rest, plan]);
      expect((await open(j, "8 18:10")).list).toBe("9 06:00");
      const asked = await j.asked("9 18:10");
      for (const dose of ["8 20:00", "9 12:00", "9 18:00"]) {
        expect(naming(asked, dose)).toEqual([]);
      }
    },
  );

  it("nor is one taken as needed before", async () => {
    const rest = daily("22:15");
    const j = await start(
      [{ times: ["08:00"], asNeeded: true }, rest],
      run("22:15", 1, 7),
    );
    await j.take("page", "8 08:10");
    await j.change("8 11:30", [detour, rest]);
    await j.change("8 11:40", [fromLast(5, "18:00"), rest]);
    expect(naming(await j.asked("8 18:10"), "8 18:00")).toEqual([]);
    expect((await open(j, "13 18:10")).today).toContain("13 18:00");
  });

  it("nor is one of a weekday taken the day before", async () => {
    const j = await start([onDays("WE", "08:00")], ["1 08:00"]);
    await j.take("page", "7 20:00", "8 08:00");
    await j.change("8 11:30", [detour]);
    await j.change("8 11:40", [onDays("MO,WE,FR", "18:00")]);
    expect((await open(j, "8 18:10")).list).toBe("10 18:00");
  });

  it("nor is one with its own name, beside another plan", async () => {
    const rest = daily("08:00");
    const j = await start(
      [fromLast(7, "09:00"), rest],
      ["1 09:00", ...run("08:00", 1, 8)],
    );
    await j.pin("8 18:10", "8 09:00");
    await j.change("8 21:30", [onDays("TH", "12:00"), rest]);
    await j.change("8 21:45", [fromLast(3, "12:00"), rest]);
    expect((await open(j, "8 21:50")).list).toBe("9 08:00");
    expect((await open(j, "11 12:10")).list).toBe("11 12:00");
  });

  it("nor is one named late, beside one taken as needed", async () => {
    const rest: Plan = { times: ["00:45"], asNeeded: true };
    const j = await start([fromLast(7, "00:45"), rest], ["1 00:45"]);
    await j.take("batch", "8 22:55", "8 00:45");
    await j.change("9 00:25", [onDays("FR", "20:30"), rest]);
    await j.change("9 08:25", [onDays("TU", "18:00"), rest]);
    expect((await open(j, "9 08:30")).list).toBe("14 18:00");
  });

  it("nor is one taken before a day of daily doses", async () => {
    const j = await start([fromLast(7, "08:00")], ["1 08:00", "8 08:10"]);
    await j.change("8 11:40", [daily("20:00")]);
    await j.change("9 09:30", [onDays("TH", "18:00")]);
    expect((await open(j, "9 18:10")).list).toBe("16 18:00");
  });

  it("a dose left open and then taken is not asked for again", async () => {
    const j = await start([fromLast(10, "04:30")], ["-1 04:30"], "-6 00:00");
    await j.asked("9 05:00");
    await j.change("9 10:30", [onDays("TU", "04:30")]);
    await j.change("9 12:00", [fromLast(28, "08:00")]);
    expect((await open(j, "9 12:01")).list).toBe("9 04:30");
    await j.take("page", "9 12:02", "9 04:30");
    expect(await open(j, "9 12:05")).toEqual({
      list: "37 08:00",
      today: [],
      reminders: [],
    });
  });
});

it("takes the last of two doses, whatever slot it stands on", async () => {
  const j = await start([fromLast(7, "09:00")], ["1 09:00"]);
  await j.take("batch", "9 10:10", "8 09:00");
  await j.take("batch", "9 18:10");
  await j.change("9 21:35", [onDays("FR", "08:00")]);
  expect((await open(j, "10 08:10")).list).toBe("17 08:00");
});

it("asks for no second dose on the day a late one was taken", async () => {
  const j = await start([onDays("WE", "08:00")], ["1 08:00"]);
  await j.take("page", "10 11:00", "8 08:00");
  await j.change("10 11:40", [daily("18:00")]);
  expect((await open(j, "10 18:10")).list).toBe("11 18:00");
});

describe("a take that names no dose", () => {
  it("is not the one skipped two days before", async () => {
    const j = await start([fromLast(2, "20:00")], ["5 20:00"]);
    await j.skip("7 20:10", "7 20:00");
    await j.skip("9 13:15", "9 20:00");
    expect((await j.take("batch", "9 14:15")).stored).toBe("9 14:15");
  });

  it("nor after the plan became one taken as needed", async () => {
    const j = await start([fromLast(2, "11:45")], ["6 11:45"]);
    await j.skip("8 12:00", "8 11:45");
    await j.change("10 20:25", [{ times: ["11:45"], asNeeded: true }]);
    expect((await j.take("page", "10 20:37")).stored).toBe("10 20:37");
  });
});

describe("the other dose of the day is asked for", () => {
  const both = [1, 2, 3, 4, 5, 6, 7].flatMap((day) => [
    `${day} 09:00`,
    `${day} 09:30`,
  ]);

  it.each([
    [[daily("09:00"), daily("09:30")], [daily("09:30")], "8 09:30"],
    [[daily("09:00", "09:30")], [daily("09:30")], "8 09:30"],
  ])("when the one taken early is taken off (%j)", async (old, next, dose) => {
    const j = await start(old, both);
    await j.take("page", "8 08:10", "8 09:00");
    await j.change("8 08:15", next);
    expect((await open(j, "8 08:16")).list).toBe(dose);
    expect((await open(j, "8 09:40")).today).toContain(dose);
  });

  it.each([[[]], [[{ times: ["09:00"], asNeeded: true } as Plan]]])(
    "also put on another time after that, beside %j",
    async (rest) => {
      const j = await start([daily("09:00"), daily("09:30")], both);
      await j.take("page", "8 07:21", "8 09:00");
      await j.change("8 07:22", [...rest, daily("09:30")]);
      await j.change("8 07:24", [...rest, daily("08:30")]);
      expect((await open(j, "8 08:40")).today).toContain("8 08:30");
    },
  );
});

it("keeps a take on its dose when its time is put right after the change", async () => {
  const rest = fromLast(3, "08:30");
  const j = await start(
    [daily("08:00"), rest],
    ["6 08:30", ...run("08:00", 1, 7)],
  );
  await j.take("page", "8 08:15", "8 08:00");
  await j.change("8 08:30", [fromLast(1, "08:00"), rest]);
  const { id } = await prisma.medicationIntakeEvent.findFirstOrThrow({
    where: { medicationId: j.medicationId, takenAt: at("8 08:15") },
  });
  vi.setSystemTime(at("8 09:30"));
  const { status } = await callRoute(eventPUT, {
    method: "PUT",
    route: "/api/medications/{id}/intake/{eventId}",
    params: { id: j.medicationId, eventId: id },
    auth: j.auth,
    body: { takenAt: at("8 08:18").toISOString() },
  });
  expect(status).toBe(200);
  expect(naming(await j.asked("8 09:35"), "8 08:00")).toEqual([]);
});
