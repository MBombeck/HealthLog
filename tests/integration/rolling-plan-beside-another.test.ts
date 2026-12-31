/**
 * A plan counted from the last dose beside another plan of the same
 * medication. Every daily dose moved the weekly one a week ahead, so it
 * never came again, and a dose just taken stayed on the list as due. The
 * rows are stored as an older version left them: nothing is repaired, every
 * reader places the plans by their own takes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";

const { loadNextDoses } =
  await import("@/lib/medications/dose-state/next-dose");
const { DOSE_LEDGER_MEDICATION_INCLUDE, loadDoseLedger } =
  await import("@/lib/medications/dose-state/ledger");
const { COMPLIANCE_MEDICATION_INCLUDE } =
  await import("@/lib/medications/adherence");
const { buildCompliancePayload } =
  await import("@/lib/medications/compliance-payload");
const { loadReminderSlots, reminderSlotKey } =
  await import("@/lib/medications/scheduling/reminder-slots");
const { expectedSlots } =
  await import("@/lib/medications/scheduling/project-today-intakes");
const { resolveSlotForWriteByBand } =
  await import("@/lib/medications/scheduling/slot-upsert");
const { resolveTakeSlotForExistingRow } =
  await import("@/lib/medications/scheduling/existing-row-slot");
const { bindNamedTake } =
  await import("@/lib/medications/scheduling/named-slot");
const { readTodayIntakes } = await import("@/lib/medications/intake-today");
const { reminderSlotDose } = await import("@/lib/medications/rolling-takes");
const { collectDoctorReportData } = await import("@/lib/doctor-report-data");
const { selectionFromLeaves } =
  await import("@/lib/report-selection/selection");
const { dedupeUserIntakeSlots } =
  await import("@/lib/medications/intake-slot-dedup");
const { runIntakeAutoTakePass } = await import("@/lib/jobs/intake-auto-take");

const TZ = "Europe/Berlin";
/** A local time in July 2026. */
const at = (day: number, time: string) =>
  new Date(`2026-07-${String(day).padStart(2, "0")}T${time}:00+02:00`);
const slot = (time: string, rollingIntervalDays?: number) => ({
  windowStart: time,
  windowEnd: time,
  timesOfDay: [time],
  rollingIntervalDays,
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

async function medicationWith(
  schedules: Array<
    ReturnType<typeof slot> & { dose?: string; unitsPerDose?: number }
  >,
  takes: { slot: Date; taken: Date }[],
  over: { autoMarkTaken?: boolean; autoMarkTakenSince?: Date } = {},
) {
  const prisma = getPrismaClient();
  const user = await prisma.user.create({
    data: { username: "mixed", email: "mixed@example.test", timezone: TZ },
  });
  const { id } = await prisma.medication.create({
    data: {
      userId: user.id,
      name: "Both",
      dose: "1",
      startsOn: new Date("2026-07-01T00:00:00Z"),
      createdAt: at(1, "00:00"),
      ...over,
      schedules: { create: schedules },
      intakeEvents: {
        create: takes.map(({ slot: scheduledFor, taken: takenAt }) => ({
          userId: user.id,
          scheduledFor,
          takenAt,
          source: "WEB" as const,
        })),
      },
    },
  });
  return { userId: user.id, id };
}

/** What each reader says at `now` about the doses still open and the next. */
async function said({ userId, id }: { userId: string; id: string }, now: Date) {
  vi.setSystemTime(now);
  const prisma = getPrismaClient();
  const medication = await prisma.medication.findUniqueOrThrow({
    where: { id },
    include: DOSE_LEDGER_MEDICATION_INCLUDE,
  });
  const next = await loadNextDoses({
    userId,
    userTz: TZ,
    now,
    medications: [medication],
  });
  const ledger = await loadDoseLedger({
    medication,
    userId,
    userTz: TZ,
    from: at(1, "00:00"),
    to: now,
    now,
  });
  const compliance = await buildCompliancePayload(
    await prisma.medication.findUniqueOrThrow({
      where: { id },
      include: COMPLIANCE_MEDICATION_INCLUDE,
    }),
    userId,
    TZ,
  );
  const { remindable, answered } = await loadReminderSlots(
    prisma,
    await prisma.medication.findUniqueOrThrow({
      where: { id },
      include: { schedules: true, scheduleRevisions: true, pauseEras: true },
    }),
    TZ,
    now,
  );
  return {
    list: next.get(id)?.slotInstant,
    state: next.get(id)?.state,
    card: compliance.complianceDisplay?.currentDose?.targetAt,
    reminded: remindable
      .filter((s) => !answered.has(reminderSlotKey(s)))
      .map((s) => s.slotInstant),
    unanswered: ledger.rows
      .filter((r) => ["missed", "upcoming"].includes(r.status))
      .map((r) => r.at),
    missed: compliance.compliance30.missed,
  };
}

const evenings = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({
    slot: at(from + i, "21:00"),
    taken: at(from + i, "20:20"),
  }));

describe("a weekly plan beside a daily one", () => {
  const plans = [slot("09:00", 7), slot("21:00")];
  const weekly = { slot: at(1, "09:00"), taken: at(1, "09:05") };

  it("comes again after a week of daily doses", async () => {
    const medication = await medicationWith(plans, [weekly, ...evenings(1, 7)]);
    const due = at(8, "09:00");
    expect(await said(medication, at(8, "09:30"))).toMatchObject({
      list: due,
      state: "due",
      card: due,
      reminded: [due, at(8, "21:00")],
      missed: 0,
    });
    const expected = await expectedSlots({
      userId: medication.userId,
      userTz: TZ,
      todayStart: at(8, "00:00"),
      todayEnd: at(9, "00:00"),
    });
    expect(expected.map((s) => +s.scheduledFor).sort()).toEqual([
      +due,
      +at(8, "21:00"),
    ]);
  });

  it("does not ask again for the daily dose just taken", async () => {
    const medication = await medicationWith(plans, [weekly, ...evenings(1, 3)]);
    const tomorrow = at(4, "21:00");
    expect(await said(medication, at(3, "20:21"))).toEqual({
      list: tomorrow,
      state: "pending",
      card: tomorrow,
      reminded: [],
      unanswered: [],
      missed: 0,
    });
  });

  it("puts a take on the slot of the plan it is for", async () => {
    const { userId, id } = await medicationWith(plans, [
      weekly,
      ...evenings(1, 2),
    ]);
    const resolved = async (takenAt: Date) =>
      (
        await resolveSlotForWriteByBand({
          userId,
          medicationId: id,
          userTz: TZ,
          takenAt,
        })
      ).slotInstant;
    vi.setSystemTime(at(3, "20:30"));
    expect(await resolved(at(3, "20:30"))).toEqual(at(3, "21:00"));
  });

  it("puts a late evening dose on its evening, the weekly one near", async () => {
    const after = at(8, "00:20");
    const slotOf = async (days: number) => {
      await truncateAllTables(getPrismaClient());
      const { userId, id: medicationId } = await medicationWith(plans, [
        weekly,
        ...evenings(1, days),
      ]);
      vi.setSystemTime(after);
      const take = { userId, medicationId, userTz: TZ, takenAt: after };
      return (await resolveSlotForWriteByBand(take)).slotInstant;
    };
    expect(await slotOf(6)).toEqual(at(7, "21:00"));
    // The evening's dose is taken: this is the weekly one, early.
    expect(await slotOf(7)).toBeNull();
  });

  it("keeps a named daily dose taken when the overdue one is taken after", async () => {
    const twice = { ...slot("08:00"), timesOfDay: ["08:00", "20:00"] };
    const both = (d: number) => [
      { slot: at(d, "08:00"), taken: at(d, "08:05") },
      { slot: at(d, "20:00"), taken: at(d, "20:05") },
    ];
    const medication = await medicationWith(
      [twice, slot("13:00", 3)],
      [
        ...[1, 2, 3, 4, 5, 6, 7, 8].flatMap(both),
        { slot: at(1, "13:00"), taken: at(1, "13:05") },
        { slot: at(4, "13:00"), taken: at(4, "13:05") },
        // Late, then the dose of the 7th later the same day.
        { slot: at(9, "08:00"), taken: at(9, "09:35") },
        { slot: at(7, "13:00"), taken: at(9, "14:35") },
      ],
    );
    const { unanswered, missed, reminded } = await said(
      medication,
      at(9, "15:35"),
    );
    expect({ unanswered, missed, reminded }).toEqual({
      unanswered: [],
      missed: 0,
      // Tonight's, not due yet.
      reminded: [at(9, "20:00")],
    });
  });

  it("leaves the daily dose open when the weekly one was taken", async () => {
    const prisma = getPrismaClient();
    const { userId, id: medicationId } = await medicationWith(
      [slot("08:30"), slot("09:00", 7)],
      [1, 2, 3, 4, 5, 6, 7]
        .map((d) => ({ slot: at(d, "08:30"), taken: at(d, "08:40") }))
        .concat(weekly),
    );
    const open = { userId, medicationId, scheduledFor: at(8, "08:30") };
    await prisma.medicationIntakeEvent.createMany({
      data: [
        open,
        // Named and taken on its minute.
        { ...open, scheduledFor: at(8, "09:00"), takenAt: at(8, "09:00") },
      ].map((row) => ({ ...row, source: "API" as const })),
    });
    vi.setSystemTime(at(8, "10:00"));
    await dedupeUserIntakeSlots(userId);
    expect(
      await prisma.medicationIntakeEvent.count({
        where: { ...open, deletedAt: null },
      }),
    ).toBe(1);
  });

  it("counts as missed in a report that begins after its last take", async () => {
    const { userId, id } = await medicationWith(plans, [
      weekly,
      { slot: at(8, "09:00"), taken: at(8, "09:00") },
      ...evenings(1, 27),
    ]);
    const now = at(28, "12:00");
    vi.setSystemTime(now);
    for (const days of [14, 20, 28]) {
      const report = await collectDoctorReportData(
        userId,
        { start: new Date(+now - days * 24 * 60 * 60 * 1000), end: now, days },
        selectionFromLeaves(["MEDICATION_LIST", "MEDICATION_COMPLIANCE"]),
      );
      expect(report.compliance[id]).toMatchObject({ missed: 1 });
    }
  });

  it("stays open after a pause it came due in", async () => {
    const medication = await medicationWith(plans, [weekly, ...evenings(1, 5)]);
    const pause = await getPrismaClient().medicationPauseEra.create({
      data: {
        medicationId: medication.id,
        userId: medication.userId,
        pausedAt: at(6, "12:00"),
      },
    });
    const during = await said(medication, at(9, "12:00"));
    expect(during.unanswered).toEqual([]);
    await getPrismaClient().medicationPauseEra.update({
      where: { id: pause.id },
      data: { resumedAt: at(10, "12:00") },
    });
    const due = at(8, "09:00");
    const resumed = await said(medication, at(10, "12:05"));
    expect(resumed).toMatchObject({ list: due, state: "overdue", card: due });
    expect(resumed.reminded).toContainEqual(due);
  });

  it("puts a take on the weekly dose the person tapped", async () => {
    // At 08:00 in the window of the daily dose; the weekly one is due at 21:00.
    const { userId, id } = await medicationWith(
      [slot("21:00", 7), slot("08:00")],
      [
        { slot: at(1, "21:00"), taken: at(1, "21:00") },
        { slot: at(8, "08:00"), taken: at(8, "07:50") },
      ],
    );
    const tapped = at(8, "21:00");
    const take = {
      userId,
      medicationId: id,
      userTz: TZ,
      takenAt: at(8, "08:10"),
    };
    vi.setSystemTime(take.takenAt);
    expect(
      await resolveTakeSlotForExistingRow({
        ...take,
        rowScheduledFor: tapped,
        rowWasTaken: false,
      }),
    ).toMatchObject({ slotInstant: tapped });
    expect(
      await bindNamedTake({
        ...take,
        bandSlot: at(8, "08:00"),
        namedSlot: tapped,
      }),
    ).toMatchObject({ canonicalSlot: tapped });
    // On its very minute it is the dose itself; a pin there is an extra one.
    expect(
      await bindNamedTake({
        ...take,
        takenAt: tapped,
        bandSlot: null,
        namedSlot: tapped,
      }),
    ).toEqual({ canonicalSlot: tapped, attributionSource: "AUTO" });
  });

  it("records the weekly dose by itself on its day", async () => {
    const medication = await medicationWith(
      plans,
      [weekly, ...evenings(1, 7)],
      {
        autoMarkTaken: true,
        autoMarkTakenSince: at(8, "00:00"),
      },
    );
    vi.setSystemTime(at(8, "22:00"));
    await runIntakeAutoTakePass(getPrismaClient(), {
      nowMs: +at(8, "22:00"),
    });
    const rows = await getPrismaClient().medicationIntakeEvent.findMany({
      where: { medicationId: medication.id, autoRecorded: true },
      orderBy: { scheduledFor: "asc" },
    });
    expect(rows.map((r) => r.scheduledFor)).toEqual([
      at(8, "09:00"),
      at(8, "21:00"),
    ]);
    expect((await said(medication, at(9, "08:00"))).list).toEqual(
      at(9, "21:00"),
    );
  });

  it("records the daily dose right after the weekly one", async () => {
    const { id } = await medicationWith(
      [slot("08:30", 7), slot("09:00")],
      [{ slot: at(1, "08:30"), taken: at(1, "08:30") }],
      { autoMarkTaken: true, autoMarkTakenSince: at(8, "00:00") },
    );
    for (const time of ["08:45", "09:15"]) {
      vi.setSystemTime(at(8, time));
      await runIntakeAutoTakePass(getPrismaClient(), { nowMs: +at(8, time) });
    }
    const rows = await getPrismaClient().medicationIntakeEvent.findMany({
      where: { medicationId: id, autoRecorded: true },
      orderBy: { scheduledFor: "asc" },
    });
    expect(rows.map((r) => r.scheduledFor)).toEqual([
      at(8, "08:30"),
      at(8, "09:00"),
    ]);
  });
});

describe("a weekly plan at the minute of a daily one", () => {
  const plans = [slot("08:00", 7), slot("08:00")];

  it("is answered by the one take, and is one dose", async () => {
    const medication = await medicationWith(plans, [
      { slot: at(1, "08:00"), taken: at(1, "07:20") },
    ]);
    expect(await said(medication, at(1, "07:25"))).toMatchObject({
      list: at(2, "08:00"),
      card: at(2, "08:00"),
      reminded: [],
      unanswered: [],
      missed: 0,
    });
  });

  it("stays open once the daily dose is missed", async () => {
    const medication = await medicationWith(plans, []);
    expect(await said(medication, at(1, "19:00"))).toMatchObject({
      list: at(1, "08:00"),
      card: at(1, "08:00"),
      reminded: [at(1, "08:00"), at(1, "08:00")],
    });
  });
});

describe("two plans counted from the last dose", () => {
  it("each keep their own rhythm", async () => {
    const medication = await medicationWith(
      [slot("09:00", 7), slot("21:00", 14)],
      [{ slot: at(1, "09:00"), taken: at(1, "09:05") }],
    );
    expect(await said(medication, at(1, "09:10"))).toMatchObject({
      list: at(1, "21:00"),
      card: at(1, "21:00"),
      unanswered: [],
    });
    await getPrismaClient().medicationIntakeEvent.create({
      data: {
        userId: medication.userId,
        medicationId: medication.id,
        scheduledFor: at(1, "21:00"),
        takenAt: at(1, "21:10"),
        source: "WEB",
      },
    });
    expect(await said(medication, at(1, "21:15"))).toMatchObject({
      list: at(8, "09:00"),
      state: "pending",
      card: at(8, "09:00"),
      reminded: [],
      unanswered: [],
      missed: 0,
    });
  });
});

describe("two plans of one kind on the same minute", () => {
  it.each([
    ["on fixed days", [slot("08:00"), slot("08:00")], at(2, "08:00")],
    [
      "counted from the last dose",
      [slot("08:00", 7), slot("08:00", 7)],
      at(8, "08:00"),
    ],
  ])("%s are answered by one take", async (_, plans, next) => {
    // Seven minutes past the hour: a slot of its own for a rolling plan.
    const medication = await medicationWith(plans, [
      { slot: at(1, "08:00"), taken: at(1, "08:07") },
    ]);
    expect(await said(medication, at(1, "08:10"))).toMatchObject({
      list: next,
      card: next,
      reminded: [],
      unanswered: [],
      missed: 0,
    });
  });

  it("stays open over the windows of both, and is one missed dose", async () => {
    const window = (start: string, end: string) => ({
      ...slot("08:00"),
      doseWindows: [{ timeOfDay: "08:00", start, end }],
    });
    const plans = [window("07:00", "08:00"), window("08:30", "09:30")];
    const medication = await medicationWith(plans, []);
    expect(await said(medication, at(1, "09:20"))).toMatchObject({
      list: at(1, "08:00"),
      state: "due",
      reminded: [at(1, "08:00")],
      unanswered: [at(1, "08:00")],
    });
    expect(await said(medication, at(2, "00:30"))).toMatchObject({
      list: at(2, "08:00"),
      missed: 1,
    });
  });
});

describe("two plans on the same minute with different amounts", () => {
  /** What each reader calls the amount due at `now`. */
  async function amounts(plans: Parameters<typeof medicationWith>[0]) {
    const now = at(8, "08:05");
    const { userId, id } = await medicationWith(
      plans,
      [1, 2, 3, 4, 5, 6, 7].map((day) => ({
        slot: at(day, "08:00"),
        taken: at(day, "08:00"),
      })),
    );
    vi.setSystemTime(now);
    const prisma = getPrismaClient();
    const medication = await prisma.medication.findUniqueOrThrow({
      where: { id },
      include: { ...DOSE_LEDGER_MEDICATION_INCLUDE, user: true },
    });
    const next = await loadNextDoses({
      userId,
      userTz: TZ,
      now,
      medications: [medication],
    });
    const [row] = await readTodayIntakes({ userId, userTz: TZ });
    const { complianceDisplay } = await buildCompliancePayload(
      await prisma.medication.findUniqueOrThrow({
        where: { id },
        include: { ...COMPLIANCE_MEDICATION_INCLUDE, schedules: true },
      }),
      userId,
      TZ,
    );
    return {
      list: next.get(id)?.slotDose,
      card: complianceDisplay?.currentDose.slotDose,
      today: row?.slotDose,
      reminders: await Promise.all(
        medication.schedules.map(({ id: scheduleId }) =>
          reminderSlotDose(prisma, medication, TZ, {
            slotInstant: at(8, "08:00"),
            scheduleId,
          }),
        ),
      ),
    };
  }
  const one = { ...slot("08:00"), dose: "1 tablet", unitsPerDose: 1 };
  const two = { dose: "2 tablets", unitsPerDose: 2 };

  it("never names one of the two amounts alone", async () => {
    const unclear = { dose: null, units: null, ambiguous: true };
    const everywhere = {
      list: unclear,
      card: unclear,
      today: unclear,
      reminders: [unclear, unclear],
    };
    expect(await amounts([one, { ...slot("08:00"), ...two }])).toMatchObject(
      everywhere,
    );
    await truncateAllTables(getPrismaClient());
    expect(await amounts([one, { ...slot("08:00", 7), ...two }])).toMatchObject(
      everywhere,
    );
  });
});
