/**
 * The reminder and the card tell one story about a dose.
 *
 * This walks the real tick
 * over a real database and asks the dose ledger, at each reminder, what
 * state the dose is in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchNotification: vi.fn().mockResolvedValue({
    dispatched: true,
    channelsAttempted: 1,
    channelsSucceeded: 1,
  }),
}));

const { dispatchNotification } = await import("@/lib/notifications/dispatcher");
const { handleReminderCheck } =
  await import("@/lib/jobs/reminder/medication-reminder-check");
const { runIntakeAutoSkipPass } = await import("@/lib/jobs/intake-auto-skip");
const { doseStateOfPhase } = await import("@/lib/jobs/reminder-phases");
const { DOSE_LEDGER_MEDICATION_INCLUDE, loadDoseLedger } =
  await import("@/lib/medications/dose-state/ledger");
const { resolveLedgerSlot } =
  await import("@/lib/medications/dose-state/resolve");
const { markMedicationTaken } = await import("@/lib/telegram-dose-writes");
const { snoozeData } = await import("@/lib/medications/snooze-scope");
const { buildMedsTodayBlock } = await import("@/lib/dashboard/meds-today");

const USER_ID = "reminder-dose-state";
const TZ = "Europe/Berlin";

type Phase = Parameters<typeof doseStateOfPhase>[0];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.mocked(dispatchNotification).mockClear();
  await truncateAllTables(getPrismaClient());
  await getPrismaClient().user.create({
    data: {
      id: USER_ID,
      username: USER_ID,
      email: `${USER_ID}@example.test`,
      timezone: TZ,
      locale: "en",
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
});

async function seed(
  schedule: {
    timesOfDay: string[];
    rrule?: string;
    daysOfWeek?: string;
    rollingIntervalDays?: number;
  },
  startsOn = "2026-06-01",
) {
  const med = await getPrismaClient().medication.create({
    data: {
      userId: USER_ID,
      name: "Fixture",
      dose: "1",
      active: true,
      startsOn: new Date(`${startsOn}T00:00:00Z`),
      createdAt: new Date("2026-06-01T00:00:00Z"),
      schedules: {
        create: {
          windowStart: "08:00",
          windowEnd: "09:00",
          scheduleType: "SCHEDULED",
          ...schedule,
        },
      },
    },
  });
  return med.id;
}

/** The state the dose ledger gives the slot, as every card reads it. */
async function stateOnCard(medicationId: string, slot: Date, now: Date) {
  const medication = await getPrismaClient().medication.findUniqueOrThrow({
    where: { id: medicationId },
    include: DOSE_LEDGER_MEDICATION_INCLUDE,
  });
  const ledger = await loadDoseLedger({
    medication,
    userId: USER_ID,
    userTz: TZ,
    from: new Date(Math.min(slot.getTime(), now.getTime()) - 6 * 86_400_000),
    to: slot > now ? slot : now,
    now,
  });
  const row = ledger.rows.find(
    (r) => r.kind === "slot" && r.at.getTime() === slot.getTime(),
  );
  return row ? resolveLedgerSlot(row, now)?.state : undefined;
}

/** Tick every quarter hour; what was said, and what the dose ledger says. */
async function walk(medicationId: string, from: string, to: string) {
  const said: string[] = [];
  for (
    let t = new Date(from).getTime();
    t <= new Date(to).getTime();
    t += 900_000
  ) {
    const now = new Date(t + 1_000);
    vi.setSystemTime(now);
    vi.mocked(dispatchNotification).mockClear();
    await handleReminderCheck([]);
    for (const [payload] of vi.mocked(dispatchNotification).mock.calls) {
      const meta = payload.metadata as { phase: Phase; scheduledAt: string };
      expect(
        await stateOnCard(medicationId, new Date(meta.scheduledAt), now),
        `${now.toISOString()} ${meta.phase}`,
      ).toBe(doseStateOfPhase(meta.phase));
      said.push(`${new Date(t).toISOString().slice(8, 16)} ${meta.phase}`);
    }
  }
  return said;
}

describe("a reminder names the state the card shows", () => {
  // Monday 2026-07-27, 08:00 in Berlin is 06:00Z.
  it("for a weekly dose", async () => {
    const id = await seed({
      timesOfDay: ["08:00"],
      rrule: "FREQ=WEEKLY;BYDAY=MO",
    });
    expect(
      await walk(id, "2026-07-26T08:00:00Z", "2026-08-02T05:00:00Z"),
    ).toEqual([
      "27T06:00 GREEN",
      "27T06:30 YELLOW",
      "28T06:00 ORANGE",
      "01T06:00 RED",
    ]);
  });

  it("for every other day and for twice a day", async () => {
    const alternate = await seed(
      { timesOfDay: ["08:00"], rrule: "FREQ=DAILY;INTERVAL=2" },
      "2026-07-27",
    );
    // Its window closes as the next one opens: due, then missed.
    expect(
      await walk(alternate, "2026-07-27T05:00:00Z", "2026-07-29T05:00:00Z"),
    ).toEqual(["27T06:00 GREEN", "27T06:30 YELLOW", "28T09:00 RED"]);

    await getPrismaClient().medication.deleteMany();
    const twice = await seed({
      timesOfDay: ["08:00", "18:00"],
      rrule: "FREQ=DAILY",
    });
    expect(
      await walk(twice, "2026-07-27T05:00:00Z", "2026-07-27T21:45:00Z"),
    ).toEqual([
      "27T06:00 GREEN",
      "27T06:30 YELLOW",
      "27T07:00 ORANGE",
      "27T10:00 RED",
      "27T16:00 GREEN",
      "27T16:30 YELLOW",
      "27T17:00 ORANGE",
      "27T20:00 RED",
    ]);
  });

  it("and comes back once after a snooze on an overdue dose", async () => {
    const id = await seed({ timesOfDay: ["08:00"], rrule: "FREQ=DAILY" });
    expect(
      await walk(id, "2026-07-27T05:00:00Z", "2026-07-27T07:15:00Z"),
    ).toEqual(["27T06:00 GREEN", "27T06:30 YELLOW", "27T07:00 ORANGE"]);
    const snoozedAt = new Date("2026-07-27T07:20:00Z");
    await getPrismaClient().medication.update({
      where: { id },
      data: snoozeData(new Date("2026-07-27T07:50:00Z"), snoozedAt),
    });
    expect(
      await walk(id, "2026-07-27T07:30:00Z", "2026-07-27T10:30:00Z"),
    ).toEqual(["27T08:00 ORANGE", "27T10:00 RED"]);
  });

  it("and once after a snooze that runs past midnight", async () => {
    // 22:00 in Berlin is 20:00Z, midnight 22:00Z.
    const id = await seed({ timesOfDay: ["22:00"], rrule: "FREQ=DAILY" });
    expect(
      await walk(id, "2026-07-27T20:00:00Z", "2026-07-27T21:30:00Z"),
    ).toEqual(["27T20:00 GREEN", "27T20:30 YELLOW", "27T21:00 ORANGE"]);
    await getPrismaClient().medication.update({
      where: { id },
      data: snoozeData(
        new Date("2026-07-27T22:05:00Z"),
        new Date("2026-07-27T21:35:00Z"),
      ),
    });
    // The reminder asked for; the missed one stays quiet, as on any night.
    expect(
      await walk(id, "2026-07-27T21:45:00Z", "2026-07-28T06:00:00Z"),
    ).toEqual(["27T22:15 ORANGE"]);
  });

  it("and stays quiet overnight without one", async () => {
    const id = await seed({ timesOfDay: ["22:00"], rrule: "FREQ=DAILY" });
    await walk(id, "2026-07-27T20:00:00Z", "2026-07-27T21:45:00Z");
    expect(
      await walk(id, "2026-07-27T22:00:00Z", "2026-07-28T06:00:00Z"),
    ).toEqual([]);
  });

  it("and at once after a snooze set before the dose time", async () => {
    const id = await seed({ timesOfDay: ["08:00"], rrule: "FREQ=DAILY" });
    await getPrismaClient().medication.update({
      where: { id },
      data: snoozeData(
        new Date("2026-07-27T05:15:00Z"),
        new Date("2026-07-27T05:05:00Z"),
      ),
    });
    // The snooze's own reminder, then the dose's as on any day.
    expect(
      await walk(id, "2026-07-27T05:15:00Z", "2026-07-27T07:15:00Z"),
    ).toEqual([
      "27T05:15 YELLOW",
      "27T06:00 GREEN",
      "27T06:30 YELLOW",
      "27T07:00 ORANGE",
    ]);
  });

  it("for a dose whose weekday the plan names without a rule", async () => {
    const id = await seed({ timesOfDay: ["08:00"], daysOfWeek: "1" });
    // The today list has minted the open row; the hourly pass must not close
    // it while the dose is overdue.
    await getPrismaClient().medicationIntakeEvent.create({
      data: {
        userId: USER_ID,
        medicationId: id,
        scheduledFor: new Date("2026-07-27T06:00:00Z"),
        source: "REMINDER",
      },
    });
    await runIntakeAutoSkipPass(getPrismaClient(), {
      nowMs: Date.parse("2026-07-28T06:05:00Z"),
    });
    expect(
      await walk(id, "2026-07-28T06:00:00Z", "2026-07-28T08:00:00Z"),
    ).toEqual(["28T06:00 ORANGE"]);
  });
});

describe("a dose that fell into a pause", () => {
  it("is neither reminded nor counted once the medication is back on", async () => {
    const id = await seed({ timesOfDay: ["08:00"], rrule: "FREQ=DAILY" });
    // Paused for a week, on again at 09:30 in Berlin, after the 08:00 dose.
    await getPrismaClient().medicationPauseEra.create({
      data: {
        medicationId: id,
        userId: USER_ID,
        pausedAt: new Date("2026-07-20T10:00:00Z"),
        resumedAt: new Date("2026-07-27T07:30:00Z"),
      },
    });
    const now = new Date("2026-07-27T07:45:00Z");
    vi.setSystemTime(now);
    expect(
      await buildMedsTodayBlock(getPrismaClient(), USER_ID, TZ, now),
    ).toMatchObject({
      scheduledToday: 0,
      nextDueAt: "2026-07-28T06:00:00.000Z",
    });
    expect(
      await walk(id, "2026-07-27T07:30:00Z", "2026-07-28T06:00:00Z"),
    ).toEqual(["28T06:00 GREEN"]);
  });

  it("is asked for all the same when the plan counts from the last take", async () => {
    // Every seven days, last taken on Monday the 20th; the next one fell due
    // on the 27th, in a pause that ended the day after. Nothing would follow
    // it if it were left out.
    const at = new Date("2026-07-20T06:00:00Z");
    const id = await seed({ timesOfDay: ["08:00"], rollingIntervalDays: 7 });
    await getPrismaClient().medication.update({
      where: { id },
      data: {
        intakeEvents: {
          create: { userId: USER_ID, scheduledFor: at, takenAt: at },
        },
        pauseEras: {
          create: {
            userId: USER_ID,
            pausedAt: new Date("2026-07-25T10:00:00Z"),
            resumedAt: new Date("2026-07-28T07:30:00Z"),
          },
        },
      },
    });
    const now = new Date("2026-07-28T07:45:00Z");
    vi.setSystemTime(now);
    expect(
      await buildMedsTodayBlock(getPrismaClient(), USER_ID, TZ, now),
    ).toMatchObject({
      nextDueAt: "2026-07-27T06:00:00.000Z",
      nextDueOverdue: true,
    });
    await handleReminderCheck([]);
    expect(dispatchNotification).toHaveBeenCalledTimes(1);
    expect(dispatchNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          phase: "ORANGE",
          scheduledAt: "2026-07-27T06:00:00.000Z",
        }),
      }),
    );
  });

  describe("and is the only one of its medication", () => {
    // Monday the 27th at 08:00 in Berlin, paused from 07:50.
    async function seedOneShot(resumedAt: string) {
      const id = await seed({ timesOfDay: ["08:00"] }, "2026-07-27");
      await getPrismaClient().medication.update({
        where: { id },
        data: {
          oneShot: true,
          endsOn: new Date("2026-07-27T00:00:00Z"),
          pauseEras: {
            create: {
              userId: USER_ID,
              pausedAt: new Date("2026-07-27T05:50:00Z"),
              resumedAt: new Date(resumedAt),
            },
          },
        },
      });
      return id;
    }

    it("is asked for once the medication is back on that day", async () => {
      const id = await seedOneShot("2026-07-27T07:30:00Z");
      const now = new Date("2026-07-27T07:45:00Z");
      vi.setSystemTime(now);
      expect(
        await buildMedsTodayBlock(getPrismaClient(), USER_ID, TZ, now),
      ).toMatchObject({
        scheduledToday: 1,
        nextDueAt: "2026-07-27T06:00:00.000Z",
      });
      expect(await stateOnCard(id, new Date("2026-07-27T06:00:00Z"), now)).toBe(
        "due",
      );
      expect(
        await walk(id, "2026-07-27T07:30:00Z", "2026-07-27T21:45:00Z"),
      ).not.toEqual([]);
    });

    it("is not held against a pause that outlasted its day", async () => {
      const id = await seedOneShot("2026-07-28T07:30:00Z");
      expect(
        await stateOnCard(
          id,
          new Date("2026-07-27T06:00:00Z"),
          new Date("2026-07-28T07:45:00Z"),
        ),
      ).toBeUndefined();
    });
  });
});

describe("the take on a missed reminder counts for the dose it names", () => {
  it.each([
    // [plan, times, missed dose, tick that says so, the tap, next dose]
    [
      "weekly",
      { timesOfDay: ["08:00"], rrule: "FREQ=WEEKLY;BYDAY=MO" },
      "2026-07-27T06:00:00Z",
      "2026-08-01T06:15:00Z",
      // A day later the tap lies in the next dose's window.
      "2026-08-02T06:30:00Z",
      "2026-08-03T06:00:00Z",
    ],
    [
      "every other day",
      { timesOfDay: ["08:00"], rrule: "FREQ=DAILY;INTERVAL=2" },
      "2026-07-27T06:00:00Z",
      "2026-07-28T09:00:00Z",
      "2026-07-28T09:20:00Z",
      "2026-07-29T06:00:00Z",
    ],
    [
      "daily",
      { timesOfDay: ["08:00"], rrule: "FREQ=DAILY" },
      "2026-07-27T06:00:00Z",
      "2026-07-27T10:00:00Z",
      "2026-07-27T10:20:00Z",
      "2026-07-28T06:00:00Z",
    ],
  ])("%s", async (_plan, schedule, missed, tick, tap, next) => {
    const id = await seed(schedule, "2026-07-27");
    expect(await walk(id, tick, tick)).toEqual([
      expect.stringMatching(/ RED$/),
    ]);
    const { scheduleId, date, timeOfDay } = vi.mocked(dispatchNotification).mock
      .calls[0][0].metadata as Record<
      "scheduleId" | "date" | "timeOfDay",
      string
    >;
    await getPrismaClient().telegramReminderMessage.create({
      data: {
        recipientUserId: USER_ID,
        medicationId: id,
        scheduleId,
        chatId: "1",
        messageId: 7,
        phase: "RED",
        date,
        timeOfDay,
      },
    });

    const now = new Date(tap);
    vi.setSystemTime(now);
    const take = await markMedicationTaken(USER_ID, id, "tap-1", "en", TZ, {
      chatId: "1",
      messageId: 7,
      dose: null,
    });
    expect(take.ok).toBe(true);

    const stateAt = (slot: string, at: Date) =>
      stateOnCard(id, new Date(slot), at);
    expect(await stateAt(missed, now)).toBe("taken_late");
    // The next dose is still open, and reminded.
    expect(await stateAt(next, new Date(next))).toBe("due");
    expect(await walk(id, next, next)).toEqual([
      expect.stringMatching(/ GREEN$/),
    ]);
  });
});
