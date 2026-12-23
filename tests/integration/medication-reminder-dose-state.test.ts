/**
 * The reminder and the card tell one story about a dose.
 *
 * The worker kept a window of its own, an hour after the dose whatever the
 * cadence, so a weekly injection was announced as "missed" five hours after
 * its time while every other surface called it due until the next day, and
 * nothing came on the days it really was overdue. This walks the real tick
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
const { doseStateOfPhase } = await import("@/lib/jobs/reminder-phases");
const { resolveDosesAt } = await import("@/lib/medications/dose-state/today");
const { snoozeData } = await import("@/lib/medications/snooze-scope");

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
      const card = await resolveDosesAt({
        userId: USER_ID,
        userTz: TZ,
        at: new Map([[medicationId, new Date(meta.scheduledAt)]]),
        now,
      });
      expect(
        card.get(medicationId)?.state,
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
});
