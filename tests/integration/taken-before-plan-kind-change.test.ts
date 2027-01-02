/**
 * A dose taken under a plan counted from the last one, before the plan is
 * changed to fixed days: every surface reads the day by the plan it was taken
 * on. Recorded without its name the take stands on its own minute, beside the
 * row put down for the planned time, and Today offered that row again once the
 * plan was no longer counted from the last dose.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { GET as exportGET } from "@/app/api/export/medications/route";
import { GET as todayGET } from "@/app/api/medications/intake/route";
import { GET as resolvedSlotsGET } from "@/app/api/medications/resolved-slots/route";
import { buildMedsTodayBlock } from "@/lib/dashboard/meds-today";
import { collectDoctorReportData } from "@/lib/doctor-report-data";
import { MCP_TOOLS } from "@/lib/mcp/tools";
import { planBackfill } from "@/lib/medications/backfill-doses";
import { openRowIsLeftover } from "@/lib/medications/dose-state/today";
import { ALL_LEAF_IDS } from "@/lib/report-selection/catalogue";
import { selectionFromLeaves } from "@/lib/report-selection/selection";
import { markMedicationTaken } from "@/lib/telegram-dose-writes";

import { callRoute } from "../kit/call-route";
import {
  at,
  clockOf,
  daily,
  fromLast,
  onDays,
  run,
  start,
  type Journey,
  type Plan,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const TZ = "Europe/Berlin";

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
});
afterEach(() => {
  vi.useRealTimers();
});

const mcp = async (j: Journey, name: string) =>
  MCP_TOOLS.find((tool) => tool.name === name)!.run(
    {
      userId: j.user.id,
      tokenId: "t",
      scopes: ["health:read"],
      binding: `${j.user.id}:t`,
      canRead: true,
      canWrite: false,
    },
    {},
  );

/** What the report of these days says of the medication's doses. */
async function report(j: Journey, from: string, to: string) {
  const data = await collectDoctorReportData(
    j.user.id,
    { start: at(from), end: at(to), days: 30 },
    selectionFromLeaves(ALL_LEAF_IDS),
  );
  return data.compliance[j.medicationId];
}

/** What each surface says of 8 July, read at `when`. */
async function dayOn(j: Journey, when: string) {
  const asked = await j.asked(when);
  const get = { method: "GET" as const, auth: j.auth };
  const today = await callRoute(todayGET, {
    ...get,
    route: "/api/medications/intake",
    query: { scope: "today" },
  });
  const slots = await callRoute(resolvedSlotsGET, {
    ...get,
    route: "/api/medications/resolved-slots",
    query: {
      from: at("8 00:00").toISOString(),
      to: at("8 23:59").toISOString(),
    },
  });
  const block = await buildMedsTodayBlock(prisma, j.user.id, TZ, at(when));
  const { rows } = await j.history(when);
  return {
    today: (today.data as Array<{ status: string }>).map((r) => r.status),
    dashboard: [block.takenToday, block.skippedToday, block.scheduledToday],
    history: rows
      .filter((r) => clockOf(r.at).startsWith("8 "))
      .map((r) => `${r.kind} ${r.intake?.takenAt ? "taken" : r.status}`),
    resolvedSlots: (
      slots.data as { medications: Array<{ slots: Array<{ state: string }> }> }
    ).medications[0]!.slots.map((s) => s.state),
    isAsked: Object.entries(asked)
      .filter(([, doses]) => [doses].flat().some((d) => d.startsWith("8 ")))
      .map(([surface]) => surface),
    leftoverOnLockScreen: await openRowIsLeftover({
      userId: j.user.id,
      medicationId: j.medicationId,
      slot: at("8 08:00"),
      now: at(when),
    }),
  };
}

const TAKEN_ONCE = {
  today: ["taken"],
  dashboard: [1, 0, 1],
  history: ["slot taken"],
  resolvedSlots: ["taken"],
  isAsked: [],
  leftoverOnLockScreen: true,
};

const KINDS: Array<[string, Plan]> = [
  ["daily at the same time", daily("08:00")],
  ["daily in the evening", daily("20:00")],
  ["the same weekday", onDays("WE", "08:00")],
  ["other weekdays", onDays("MO,FR", "08:00")],
];

describe.each([2, 3, 7])("every %i days", (every) => {
  /** Today was opened before the dose, so its row for 08:00 exists. */
  async function taken() {
    const j = await start([fromLast(every, "08:00")], [`${8 - every} 08:00`]);
    await j.asked("8 07:30");
    expect((await j.take("page", "8 08:02")).stored).toBe("8 08:02");
    return j;
  }

  it.each(KINDS)("changed to %s", async (_name, next) => {
    const j = await taken();
    expect(await dayOn(j, "8 08:31")).toEqual(TAKEN_ONCE);
    const before = {
      report: await report(j, "1 00:00", "8 23:59"),
      compliance: await mcp(j, "get_medication_compliance"),
    };

    await j.change("8 08:32", [next]);
    for (const now of ["8 08:33", "8 20:05"]) {
      expect(await dayOn(j, now), now).toEqual(TAKEN_ONCE);
    }
    expect(await report(j, "1 00:00", "8 23:59")).toEqual(before.report);
    expect(
      (await exported(j))
        .split("\n")
        .filter((l) => /,2026-07-08T08:02/.test(l)),
    ).toHaveLength(1);
    const { medications } = (await mcp(j, "get_medication_schedule")) as {
      medications: Array<{ nextDueAt: string; overdue: boolean }>;
    };
    expect(medications[0]!.overdue).toBe(false);
    expect(+new Date(medications[0]!.nextDueAt)).toBeGreaterThan(
      +at("9 00:00"),
    );
    expect(before.compliance).toMatchObject({ present: true });
  });

  it("a button of the old reminder records no second dose", async () => {
    const j = await taken();
    const { id: scheduleId } = await prisma.medicationSchedule.findFirstOrThrow(
      { where: { medicationId: j.medicationId } },
    );
    await prisma.telegramReminderMessage.create({
      data: {
        recipientUserId: j.user.id,
        medicationId: j.medicationId,
        scheduleId,
        chatId: "1",
        messageId: 7,
        phase: "GREEN",
        date: "2026-07-08",
        timeOfDay: "08:00",
      },
    });
    await j.change("8 08:32", [daily("20:00")]);
    vi.setSystemTime(at("8 08:40"));
    await markMedicationTaken(
      j.user.id,
      j.medicationId,
      "telegram:cb:1:7",
      "en",
      TZ,
      { chatId: "1", messageId: 7, dose: null },
    );
    const takes = await prisma.medicationIntakeEvent.count({
      where: { deletedAt: null, takenAt: { gte: at("8 00:00") } },
    });
    expect(takes).toBe(1);
  });

  /** The days of the plan before, and another beside it or none. */
  async function opened(beside: Plan[]) {
    const plans = [fromLast(every, "08:00"), ...beside];
    const taken = [`${8 - every} 08:00`, ...beside.flatMap(() => EVENINGS)];
    const j = await start(plans, taken);
    await j.asked("8 07:30");
    return j;
  }
  const EVENINGS = run("21:00", 8 - every, 7);
  const ofToday = (doses: string[]) =>
    doses.filter((dose) => dose.startsWith("8 ") && dose !== "8 21:00");

  describe.each([
    ["alone", []],
    ["beside a daily plan", [daily("21:00")]],
  ] as Array<[string, Plan[]]>)("%s", (_where, beside) => {
    it.each([
      ["07:00", "08:00"],
      ["08:00", "08:00"],
      ["18:00", "18:00"],
    ])(
      "still open, changed to daily at %s: due once, at %s",
      async (next, time) => {
        const j = await opened(beside);
        await j.change("8 11:40", [daily(next), ...beside]);
        for (const now of ["8 11:41", "8 18:05"]) {
          const asked = await j.asked(now);
          expect(asked.list, now).toBe(`8 ${time}`);
          expect(asked.card, now).toBe(`8 ${time}`);
          expect(ofToday(asked.today), now).toEqual([`8 ${time}`]);
          expect(ofToday(asked.slots), now).toEqual([`8 ${time}`]);
        }
        await j.take("page", "8 18:10", "8 08:00");
        const after = await j.asked("8 18:11");
        expect(ofToday([after.list ?? "", ...after.today])).toEqual([]);
        const { rows } = await j.history("9 00:30");
        expect(
          rows.filter((r) => ofToday([clockOf(r.at)]).length > 0),
        ).toHaveLength(1);
      },
    );

    it.each([
      ["taken by its name", "8 08:00", "take"],
      ["taken without a name", undefined, "take"],
      ["skipped", "8 08:00", "skip"],
    ] as const)("%s, asked for no more", async (_how, named, act) => {
      for (const time of ["07:00", "08:00", "18:00"]) {
        await truncateAllTables(prisma);
        const j = await opened(beside);
        if (act === "skip") await j.skip("8 08:02", named!);
        else await j.take("page", "8 08:02", named);
        await j.change("8 11:40", [daily(time), ...beside]);
        for (const now of ["8 11:41", "8 18:05", "8 20:30"]) {
          const asked = await j.asked(now);
          const all = Object.values(asked).flat() as string[];
          expect(ofToday(all), `${time} at ${now}`).toEqual([]);
        }
        const { rows } = await j.history("9 00:30");
        const own = rows.filter((r) => ofToday([clockOf(r.at)]).length > 0);
        expect(own, time).toHaveLength(1);
        expect(own[0]!.status, time).not.toBe("missed");
      }
    });
  });

  it("due days ago and still open, it is the first dose of the new plan", async () => {
    const due = every === 7 ? 8 : 9;
    const last = `${due - every} 08:00`;
    const j = await start([fromLast(every, "08:00")], [last]);
    await j.asked("9 20:00");
    expect((await j.asked("10 11:39")).list).toBe(`${due} 08:00`);
    await j.change("10 11:40", [daily("18:00")]);
    const asked = await j.asked("10 11:41");
    expect(asked.list).toBe("10 18:00");
    expect(asked.today).toEqual(["10 18:00"]);
  });
});

describe.each([
  ["every 7 days", fromLast(7, "08:00"), "1 08:00"],
  ["every 3 days", fromLast(3, "08:00"), "5 08:00"],
  ["every 2 days", fromLast(2, "08:00"), "6 08:00"],
  ["on Wednesdays", onDays("WE", "08:00"), "1 08:00"],
])("%s, left open on Wednesday and changed to daily", (_name, plan, last) => {
  it.each([
    ["07:00", "alone", []],
    ["08:00", "alone", []],
    ["08:00", "beside a daily plan", [daily("21:00")]],
  ] as Array<[string, string, Plan[]]>)(
    "at %s, %s: Thursday asks for Thursday's alone",
    async (time, _where, beside) => {
      const evenings = beside.length > 0 ? run("21:00", 1, 7) : [];
      const j = await start([plan, ...beside], [last, ...evenings]);
      await j.asked("8 07:30");
      await j.change("8 11:40", [daily(time), ...beside]);
      // Without the evening plan and the doses of the next day.
      const own = (asked: Asked, day: number) =>
        [asked.list, asked.card, asked.today, asked.reminders, asked.slots].map(
          (doses) =>
            [doses ?? []]
              .flat()
              .filter((d) => !d.endsWith("21:00") && parseInt(d) <= day),
        );
      // Asked for all of Wednesday.
      const open = own(await j.asked("8 11:41"), 8);
      expect(new Set(open.flat()).size).toBe(1);
      expect(open.every((doses) => doses.length === 1)).toBe(true);
      for (const now of ["9 07:59", "9 08:05", "9 11:00"]) {
        const [list, , today, reminders, slots] = own(await j.asked(now), 9);
        const isDue = now >= `9 ${time}`;
        expect([list, today, slots], now).toEqual(Array(3).fill([`9 ${time}`]));
        expect(reminders, now).toEqual(isDue ? [`9 ${time}`] : []);
      }
      expect((await j.take("page", "9 11:10")).stored).toBe(`9 ${time}`);
      const after = own(await j.asked("9 11:11"), 9).flat();
      expect(after).toEqual([]);
      const { rows } = await j.history("9 11:12");
      const ofDay = rows.filter((r) => clockOf(r.at) === `9 ${time}`);
      expect(ofDay.map((r) => clockOf(r.intake!.takenAt))).toEqual(["9 11:10"]);
    },
  );
});
type Asked = Awaited<ReturnType<Journey["asked"]>>;

async function exported(j: Journey): Promise<string> {
  const res = await callRoute(exportGET, {
    method: "GET",
    route: "/api/export/medications",
    auth: j.auth,
    query: { medicationId: j.medicationId },
  });
  expect(res.status).toBe(200);
  const text = String(res.body);
  return text.slice(text.indexOf("# Intake history"));
}

describe("a past window after the change", () => {
  it("counts a dose due before the report began, taken in it", async () => {
    const j = await start([fromLast(3, "23:30")], ["1 23:30", "4 23:30"]);
    await j.take("page", "8 00:20", "7 23:30");
    vi.setSystemTime(at("10 12:00"));
    const before = await report(j, "8 00:00", "10 12:00");
    expect(before).toMatchObject({ taken: 1, total: 1 });
    await j.change("10 12:01", [daily("20:00")]);
    vi.setSystemTime(at("10 12:02"));
    expect(await report(j, "8 00:00", "10 12:00")).toEqual(before);
  });

  it("knows the last dose before the report began", async () => {
    const j = await start([fromLast(3, "08:00")], ["2 08:00"]);
    vi.setSystemTime(at("20 12:00"));
    const before = await report(j, "4 00:00", "19 00:00");
    await j.change("20 12:01", [daily("20:00")]);
    vi.setSystemTime(at("20 12:02"));
    expect(await report(j, "4 00:00", "19 00:00")).toEqual(before);
  });

  it("offers the same doses to record for past days", async () => {
    const j = await start([fromLast(2, "08:00")], ["1 08:00"]);
    const open = async (now: string) => {
      vi.setSystemTime(at(now));
      const plan = await planBackfill({
        userId: j.user.id,
        userTz: TZ,
        medicationId: j.medicationId,
        range: { from: "2026-07-02", to: "2026-07-09" },
        now: at(now),
      });
      return plan!.slots.map(clockOf);
    };
    const before = await open("10 12:00");
    expect(before.length).toBeGreaterThan(1);
    await j.change("10 12:01", [daily("20:00")]);
    expect(await open("10 12:02")).toEqual(before);
  });
});

it("counts the doses of a daily plan beside it as before", async () => {
  const plans = [daily("08:00"), fromLast(7, "09:00")];
  const j = await start(plans, [...run("08:00", 1, 7), "1 09:00"]);
  await j.asked("8 07:30");
  await j.take("page", "8 08:05", "8 08:00");
  await j.take("page", "8 08:50", "8 09:00");
  await j.change("8 09:10", [daily("08:00"), onDays("WE", "09:00")]);
  const day = await dayOn(j, "8 09:11");
  expect(day).toMatchObject({
    today: ["taken", "taken"],
    dashboard: [2, 0, 2],
    isAsked: [],
  });
});
