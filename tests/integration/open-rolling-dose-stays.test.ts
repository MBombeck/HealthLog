/**
 * The dose of a plan counted from the last one stays the next dose until it
 * is taken or skipped. Once its window was over the nightly pass counted it as
 * missed, and it went: the list named the dose after it, then none at all, and
 * the card a third day. A weekly injection nobody recorded was forgotten.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchNotification: vi.fn(async () => ({
    dispatched: true,
    channelsAttempted: 1,
    channelsSucceeded: 1,
  })),
}));

import { callRoute, type HttpMethod } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const { dispatchNotification } = await import("@/lib/notifications/dispatcher");
const { handleReminderCheck } =
  await import("@/lib/jobs/reminder/medication-reminder-check");
const { runIntakeAutoSkipPass } = await import("@/lib/jobs/intake-auto-skip");
const { buildMedsTodayBlock } = await import("@/lib/dashboard/meds-today");
const { buildMedicationsList } = await import("@/lib/medications/list-read");
const { buildCompliancePayload } =
  await import("@/lib/medications/compliance-payload");
const { COMPLIANCE_MEDICATION_INCLUDE } =
  await import("@/lib/medications/adherence");
const { getMedicationScheduleTool } =
  await import("@/lib/mcp/tools/get-medication-schedule");

const TZ = "Europe/Berlin";
const DAY = 24 * 60 * 60 * 1000;
/** A local time `day` days into July 2026, two hours ahead of UTC. */
const at = (day: number, time: string) =>
  new Date(Date.parse(`2026-07-01T${time}:00+02:00`) + (day - 1) * DAY);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

type Row = { slot: Date; takenAt?: Date };

/** A weekly dose at 09:00, last taken on 1 July, beside other plans. */
async function weekly(
  over: {
    beside?: string[];
    fixed?: boolean;
    asNeeded?: boolean;
    endsOn?: Date;
    takes?: Row[];
  } = {},
) {
  const prisma = getPrismaClient();
  vi.setSystemTime(at(1, "00:00"));
  const user = await makeUser({ timezone: TZ });
  const auth = await makeSession(user);
  const { id } = await prisma.medication.create({
    data: {
      userId: user.id,
      name: "Weekly",
      dose: "1",
      startsOn: new Date("2026-07-01T00:00:00Z"),
      endsOn: over.endsOn,
      createdAt: at(1, "00:00"),
      schedules: {
        create: [
          {
            windowStart: "09:00",
            windowEnd: "09:00",
            timesOfDay: ["09:00"],
            ...(over.fixed ? { daysOfWeek: "3" } : { rollingIntervalDays: 7 }),
          },
          ...(over.beside ?? []).map((time) => ({
            windowStart: time,
            windowEnd: time,
            timesOfDay: [time],
          })),
          ...(over.asNeeded
            ? [
                {
                  windowStart: "08:00",
                  windowEnd: "20:00",
                  scheduleType: "PRN" as const,
                },
              ]
            : []),
        ],
      },
      intakeEvents: {
        create: [{ slot: at(1, "09:00") }, ...(over.takes ?? [])].map(
          ({ slot, takenAt = slot }) => ({
            userId: user.id,
            scheduledFor: slot,
            takenAt,
          }),
        ),
      },
    },
  });

  const call = async (
    handler: Parameters<typeof callRoute>[0],
    method: HttpMethod,
    route: string,
    body?: unknown,
  ) => {
    const answer = await callRoute<Record<string, unknown>>(handler, {
      method,
      route,
      auth,
      body,
      params: route.includes("{id}") ? { id } : {},
    });
    expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
    return answer.data;
  };
  const rows = async () =>
    (
      await prisma.medicationIntakeEvent.findMany({
        where: { medicationId: id, deletedAt: null },
        orderBy: { scheduledFor: "asc" },
      })
    ).filter((r) => r.takenAt || r.skipped);
  return { user, id, call, rows };
}
type World = Awaited<ReturnType<typeof weekly>>;

/** Every surface at `now`: the date it names, and the card's whole answer. */
async function said({ user, id }: World, now: Date) {
  vi.setSystemTime(now);
  const prisma = getPrismaClient();
  const [listed] = await buildMedicationsList(user.id, TZ);
  const compliance = await buildCompliancePayload(
    await prisma.medication.findUniqueOrThrow({
      where: { id },
      include: COMPLIANCE_MEDICATION_INCLUDE,
    }),
    user.id,
    TZ,
  );
  const block = await buildMedsTodayBlock(prisma, user.id, TZ, now);
  const tool = (await getMedicationScheduleTool.run(
    { userId: user.id } as Parameters<typeof getMedicationScheduleTool.run>[0],
    {},
  )) as { medications?: { nextDueAt: string | null; overdue: boolean }[] };
  const mcp = tool.medications?.[0];
  const current = compliance.complianceDisplay!.currentDose;
  const iso = (d: Date | string | null | undefined) =>
    d ? new Date(d).toISOString() : null;
  return {
    named: {
      list: [iso(listed?.nextDueAt as string), listed?.nextDueOverdue],
      card: [iso(current.targetAt), current.state === "overdue"],
      dashboard: [iso(block.nextDueAt), block.nextDueOverdue],
      mcp: [iso(mcp?.nextDueAt), mcp?.overdue],
    },
    current,
    cycle: compliance.complianceDisplay!.currentCycle,
    rate: [compliance.compliance30.taken, compliance.compliance30.missed],
  };
}
const everywhere = (slot: Date, overdue: boolean) =>
  Object.fromEntries(
    ["list", "card", "dashboard", "mcp"].map((surface) => [
      surface,
      [slot.toISOString(), overdue],
    ]),
  );

/** The worker by day and the nightly pass, up to `now`. */
async function live(from: number, to: number) {
  for (let day = from; day <= to; day++) {
    for (const time of ["09:05", "13:30"]) {
      vi.setSystemTime(at(day, time));
      await handleReminderCheck([]);
    }
    vi.setSystemTime(at(day + 1, "03:15"));
    await runIntakeAutoSkipPass(getPrismaClient());
  }
}
/** The doses the worker sent a reminder for. */
const remindedOf = () => [
  ...new Set(
    vi
      .mocked(dispatchNotification)
      .mock.calls.map(([{ metadata }]) => metadata!.scheduledAt),
  ),
];
const evenings = (to: number): Row[] =>
  Array.from({ length: to }, (_, i) => ({ slot: at(i + 1, "21:00") }));

const BY = {
  web: async ({ call }: World, body: Record<string, unknown>) =>
    call(
      (await import("@/app/api/medications/[id]/intake/route")).POST,
      "POST",
      "/api/medications/{id}/intake",
      body,
    ),
  // What the app sends for a dose whose slot it no longer knows.
  phone: async ({ call, id }: World, body: Record<string, unknown>) =>
    call(
      (await import("@/app/api/medications/intake/bulk/route")).POST,
      "POST",
      "/api/medications/intake/bulk",
      {
        entries: [
          {
            medicationId: id,
            scheduledFor: new Date().toISOString(),
            idempotencyKey: crypto.randomUUID(),
            ...body,
          },
        ],
      },
    ),
};
const skipNow = () => ({
  skipped: true,
  scheduledFor: new Date().toISOString(),
});
const takeNow = () => ({ skipped: false, takenAt: new Date().toISOString() });

describe("a weekly dose nobody recorded", () => {
  it.each([1, 6, 9, 20])(
    "stays the next dose, overdue, %i days later",
    async (late) => {
      const world = await weekly();
      await live(8, 7 + late);
      const now = at(8 + late, "14:00");
      const { named, current, cycle } = await said(world, now);
      expect(named).toEqual(everywhere(at(8, "09:00"), true));
      expect(cycle.nextDueAt).toEqual(at(8, "09:00"));
      expect(current).toMatchObject({
        status: "overdue",
        state: "overdue",
        targetAt: at(8, "09:00"),
        dueAt: at(7, "09:00"),
        overdueSince: at(9, "09:00"),
        lateTakeCounts: true,
        takenLate: false,
      });
      // Past its window the ledger holds no open slot for a tap to name.
      if (late > 5) expect(current.pastOpenAt).toEqual(at(8, "09:00"));
      // An app drops a dose whose cutoff has passed.
      expect(+current.missedAfter!).toBeGreaterThan(
        +now + (late > 5 ? 7 : 3) * DAY,
      );
      const later = await said(world, new Date(+now + 60 * 60 * 1000));
      expect(later.current.missedAfter).toEqual(current.missedAfter);
    },
  );

  it("stays beside a plan for as needed, which asks for no dose", async () => {
    const world = await weekly({ asNeeded: true });
    await live(8, 13);
    const { named, current } = await said(world, at(14, "14:00"));
    expect(named).toEqual(everywhere(at(8, "09:00"), true));
    expect(current.targetAt).toEqual(at(8, "09:00"));
  });

  it("is answered by two skips on the day the next dose is due", async () => {
    const world = await weekly();
    await live(8, 14);
    for (const time of ["08:35", "09:20"]) {
      vi.setSystemTime(at(15, time));
      await BY.phone(world, skipNow());
    }
    expect((await said(world, at(15, "09:25"))).named).toEqual(
      everywhere(at(22, "09:00"), false),
    );
  });

  it("is missed once in the adherence, and reminded of each week", async () => {
    const world = await weekly();
    await live(8, 13);
    vi.mocked(dispatchNotification).mockClear();
    await live(14, 27);
    // On the 15th and the 22nd.
    expect(dispatchNotification).toHaveBeenCalledTimes(2);
    expect(remindedOf()).toEqual([at(8, "09:00").toISOString()]);
    expect((await said(world, at(28, "14:00"))).rate).toEqual([1, 1]);
  });

  it("stays behind a daily dose that is due, and before one that is not", async () => {
    const world = await weekly({ beside: ["21:00"], takes: evenings(27) });
    await live(8, 27);
    const afternoon = await said(world, at(28, "14:00"));
    expect(afternoon.named).toEqual(everywhere(at(8, "09:00"), true));
    const evening = await said(world, at(28, "21:10"));
    expect(evening.named).toEqual(everywhere(at(28, "21:00"), false));
  });

  it.each([1, 6, 20])(
    "taken after %i days, places the next one a week on",
    async (late) => {
      for (const by of ["web", "phone"] as const) {
        await truncateAllTables(getPrismaClient());
        const world = await weekly();
        await live(8, 7 + late);
        vi.setSystemTime(at(8 + late, "14:00"));
        await BY[by](world, takeNow());
        const { named } = await said(world, at(8 + late, "14:05"));
        expect(named.list).toEqual([
          at(15 + late, "09:00").toISOString(),
          false,
        ]);
      }
    },
  );

  it.each([1, 6, 20])(
    "is answered by a skip sent %i days late with the time of the tap",
    async (late) => {
      for (const by of ["web", "phone"] as const) {
        await truncateAllTables(getPrismaClient());
        const world = await weekly();
        await live(8, 7 + late);
        vi.setSystemTime(at(8 + late, "14:00"));
        await BY[by](world, skipNow());
        // The first date of the same rhythm that is not over.
        const next = at(8 + Math.ceil(late / 7) * 7, "09:00");
        expect((await said(world, at(8 + late, "14:05"))).named).toEqual(
          everywhere(next, false),
        );
        expect((await world.rows()).at(-1)).toMatchObject({
          scheduledFor: at(8, "09:00"),
          skipped: true,
        });
        // From a second phone, or a retry: not the dose after it.
        vi.setSystemTime(at(8 + late, "14:10"));
        await BY[by](world, skipNow());
        expect((await said(world, at(8 + late, "14:15"))).named).toEqual(
          everywhere(next, false),
        );
      }
    },
  );

  it("is not asked for again once the skip got a time", async () => {
    const world = await weekly();
    vi.setSystemTime(at(8, "20:40"));
    await BY.web(world, {
      skipped: true,
      scheduledFor: at(8, "09:00").toISOString(),
    });
    await getPrismaClient().medicationIntakeEvent.updateMany({
      where: { skipped: true },
      data: { takenAt: at(9, "02:40") },
    });
    expect((await said(world, at(14, "07:40"))).named).toEqual(
      everywhere(at(15, "09:00"), false),
    );
  });

  it.each([
    ["time", { timesOfDay: ["10:00"], windowStart: "10:00" }, at(8, "10:00")],
    // The dose that was open, not one of the 6th nobody was ever asked for.
    ["interval", { rollingIntervalDays: 5 }, at(8, "09:00")],
  ])("is still asked for after a change of the %s", async (_, change, due) => {
    const world = await weekly();
    await live(8, 14);
    vi.setSystemTime(at(15, "10:00"));
    await world.call(
      (await import("@/app/api/medications/[id]/route")).PUT,
      "PUT",
      "/api/medications/{id}",
      {
        schedules: [
          {
            windowStart: "09:00",
            windowEnd: "09:00",
            timesOfDay: ["09:00"],
            rollingIntervalDays: 7,
            ...change,
          },
        ],
      },
    );
    expect(
      await getPrismaClient().medicationScheduleRevision.count(),
    ).toBeGreaterThan(0);
    expect((await said(world, at(15, "14:00"))).named).toEqual(
      everywhere(due, true),
    );
  });

  it("follows the plan's start when it is moved", async () => {
    const world = await weekly();
    await live(8, 14);
    vi.setSystemTime(at(15, "10:00"));
    const { PUT } = await import("@/app/api/medications/[id]/route");
    const startOn = (startsOn: string) =>
      world.call(PUT, "PUT", "/api/medications/{id}", { startsOn });
    for (const [start, named] of [
      ["2026-07-15", everywhere(at(15, "09:00"), false)],
      ["2026-07-01", everywhere(at(8, "09:00"), true)],
      ["2026-06-20", everywhere(at(8, "09:00"), true)],
    ] as const) {
      await startOn(start);
      expect((await said(world, at(15, "14:00"))).named, start).toEqual(named);
    }
  });

  it("starts today, whatever dose before is entered", async () => {
    for (const daysAgo of [8, 14, 20]) {
      await truncateAllTables(getPrismaClient());
      const world = await weekly();
      await getPrismaClient().medication.update({
        where: { id: world.id },
        data: { startsOn: new Date("2026-07-24T00:00:00Z") },
      });
      await getPrismaClient().medicationIntakeEvent.updateMany({
        data: {
          scheduledFor: at(24 - daysAgo, "09:00"),
          takenAt: at(24 - daysAgo, "09:00"),
        },
      });
      expect((await said(world, at(24, "14:00"))).named).toEqual(
        everywhere(at(24, "09:00"), false),
      );
    }
  });

  it.each(["phone", "web"] as const)(
    "is reminded of after two skips the day before (%s)",
    async (by) => {
      const world = await weekly();
      await live(8, 27);
      // The first answers the forgotten dose, the second is the same decision
      // again and no answer to the dose of the next day.
      for (const time of ["11:00", "11:03"]) {
        vi.setSystemTime(at(28, time));
        await BY[by](world, skipNow());
      }
      vi.mocked(dispatchNotification).mockClear();
      expect((await said(world, at(29, "09:30"))).named).toEqual(
        everywhere(at(29, "09:00"), false),
      );
      await live(29, 30);
      expect(remindedOf()).toEqual([at(29, "09:00").toISOString()]);
    },
  );

  it("sends no reminder for a dose from before the start", async () => {
    // Taken on the 1st; every 7 days, and a start on the 10th.
    for (const [start, day] of [
      ["2026-07-10", 10],
      ["2026-07-08", 8],
    ] as const) {
      await truncateAllTables(getPrismaClient());
      const world = await weekly();
      await getPrismaClient().medication.update({
        where: { id: world.id },
        data: { startsOn: new Date(`${start}T00:00:00Z`) },
      });
      vi.mocked(dispatchNotification).mockClear();
      await live(8, 16);
      expect(remindedOf(), start).toEqual([at(day, "09:00").toISOString()]);
      expect((await said(world, at(16, "14:00"))).named).toEqual(
        everywhere(at(day, "09:00"), true),
      );
    }
  });

  it("keeps a skip minutes after the take an entry of its own", async () => {
    const world = await weekly();
    vi.setSystemTime(at(8, "14:00"));
    await BY.phone(world, takeNow());
    vi.setSystemTime(at(8, "14:05"));
    await BY.phone(world, skipNow());
    expect((await said(world, at(8, "14:10"))).named.list).toEqual([
      at(15, "09:00").toISOString(),
      false,
    ]);
  });

  it("keeps a skip apart while a daily dose is open as well", async () => {
    const world = await weekly({ beside: ["21:00"], takes: evenings(27) });
    await live(8, 27);
    vi.setSystemTime(at(28, "21:10"));
    await BY.phone(world, skipNow());
    expect((await said(world, at(28, "21:12"))).named).toEqual(
      everywhere(at(28, "21:00"), false),
    );
    await BY.web(world, {
      skipped: true,
      scheduledFor: at(28, "21:00").toISOString(),
    });
    expect((await said(world, at(28, "21:14"))).named).toEqual(
      everywhere(at(8, "09:00"), true),
    );
    await BY.web(world, {
      skipped: true,
      scheduledFor: at(8, "09:00").toISOString(),
    });
    expect((await said(world, at(28, "21:16"))).named).toEqual(
      everywhere(at(29, "09:00"), false),
    );
  });

  it("does not close today's dose by a skip entered for the past", async () => {
    const world = await weekly();
    vi.setSystemTime(at(8, "10:00"));
    await BY.web(world, {
      skipped: true,
      scheduledFor: at(4, "09:00").toISOString(),
    });
    expect((await said(world, at(8, "10:05"))).named).toEqual(
      everywhere(at(8, "09:00"), false),
    );
  });

  it.each([4, 25])(
    "asks for nothing in a pause of %i days, and for one dose after it",
    async (days) => {
      const world = await weekly();
      const { PUT } = await import("@/app/api/medications/[id]/route");
      const setActive = (active: boolean) =>
        world.call(PUT, "PUT", "/api/medications/{id}", { active });
      await live(8, 14);
      vi.setSystemTime(at(15, "10:00"));
      await setActive(false);
      vi.mocked(dispatchNotification).mockClear();
      await live(16, 14 + days);
      expect(dispatchNotification).not.toHaveBeenCalled();
      const { named } = await said(world, at(14 + days, "14:00"));
      expect([named.dashboard, named.mcp]).toEqual([
        [null, false],
        [null, undefined],
      ]);

      const back = 15 + days;
      vi.setSystemTime(at(back, "10:00"));
      await setActive(true);
      expect((await said(world, at(back, "14:00"))).named).toEqual(
        everywhere(at(8, "09:00"), true),
      );
      await live(back, back + 9);
      // At its next time after the pause, for the same dose.
      expect(dispatchNotification).toHaveBeenCalledTimes(1);
      expect(remindedOf()).toEqual([at(8, "09:00").toISOString()]);
      const now = at(back + 10, "14:00");
      expect((await said(world, now)).named).toEqual(
        everywhere(at(8, "09:00"), true),
      );
      await BY.web(world, takeNow());
      expect((await said(world, now)).named).toEqual(
        everywhere(at(back + 17, "09:00"), false),
      );
    },
  );

  it("comes back after a pause that began later, and ends with the course", async () => {
    const world = await weekly();
    await live(8, 14);
    await getPrismaClient().medicationPauseEra.create({
      data: {
        medicationId: world.id,
        userId: world.user.id,
        pausedAt: at(15, "10:00"),
        resumedAt: at(20, "10:00"),
      },
    });
    expect((await said(world, at(20, "14:00"))).named).toEqual(
      everywhere(at(8, "09:00"), true),
    );

    await truncateAllTables(getPrismaClient());
    const ended = await weekly({ endsOn: new Date("2026-07-12T00:00:00Z") });
    await live(8, 15);
    expect((await said(ended, at(16, "14:00"))).named.list).toEqual([
      null,
      false,
    ]);
  });

  it("leaves a dose on a fixed weekday as it was", async () => {
    const world = await weekly({ fixed: true });
    await live(8, 14);
    expect((await said(world, at(14, "14:00"))).named).toEqual(
      everywhere(at(15, "09:00"), false),
    );
  });
});
