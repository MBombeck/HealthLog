/**
 * A lock screen shows a dose until it is no longer open, by the rule every
 * other reader follows. It looked for an answered row at the slot instead,
 * and a take of a plan counted from the last dose is stored on its own
 * instant: taken an hour late in the browser, the phone went on asking.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";

const { liveActivityEndState } =
  await import("@/lib/notifications/live-activity-answered");

const TZ = "Europe/Berlin";
const at = (time: string, day = 22) =>
  new Date(`2026-07-${String(day).padStart(2, "0")}T${time}:00+02:00`);
const plan = (time: string, rollingIntervalDays?: number) => ({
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

type Row = { slot: Date; taken?: Date; skipped?: boolean };

async function medicationWith(
  schedules: ReturnType<typeof plan>[],
  rows: Row[],
) {
  const prisma = getPrismaClient();
  const user = await prisma.user.create({
    data: { username: "lock", email: "lock@example.test", timezone: TZ },
  });
  const { id } = await prisma.medication.create({
    data: {
      userId: user.id,
      name: "Shown",
      dose: "1",
      startsOn: new Date("2026-07-15T00:00:00Z"),
      createdAt: at("00:00", 15),
      schedules: { create: schedules },
      intakeEvents: {
        create: rows.map(({ slot, taken = null, skipped = false }) => ({
          userId: user.id,
          scheduledFor: slot,
          takenAt: taken,
          skipped,
          source: "WEB" as const,
        })),
      },
    },
  });
  /** Whether the lock screen goes on showing the dose at `slot`. */
  const shows = async (slot: Date, now: Date) => {
    vi.setSystemTime(now);
    return (
      (await liveActivityEndState(user.id, {
        medicationId: id,
        slotInstant: slot,
      })) === null
    );
  };
  return { id, shows };
}

const weekly = plan("09:00", 7);
const lastWeek = { slot: at("09:00", 15), taken: at("09:00", 15) };

describe("the lock screen of a dose", () => {
  it.each([
    ["an hour late", "10:05"],
    ["early", "07:30"],
  ])(
    "ends once a dose counted from the last one is taken %s",
    async (_name, time) => {
      const { id, shows } = await medicationWith([weekly], [lastWeek]);
      const due = at("09:00");
      const taken = at(time);
      expect(await shows(due, taken)).toBe(true);
      // As the today list stores it: the open row goes to the take.
      await getPrismaClient().medicationIntakeEvent.updateMany({
        where: { medicationId: id, takenAt: null },
        data: { scheduledFor: taken, takenAt: taken },
      });
      expect(await shows(due, taken)).toBe(false);

      // Taken back, the dose is open and stays.
      await getPrismaClient().medicationIntakeEvent.deleteMany({
        where: { medicationId: id, takenAt: taken },
      });
      expect(await shows(due, taken)).toBe(true);
    },
  );

  it("keeps a dose nobody answered, with its row gone", async () => {
    const { shows } = await medicationWith([plan("20:00")], []);
    expect(await shows(at("20:00", 21), at("00:20"))).toBe(true);
  });

  it("ends once the dose is skipped", async () => {
    const { shows } = await medicationWith(
      [plan("09:00")],
      [{ slot: at("09:00"), skipped: true }],
    );
    expect(await shows(at("09:00"), at("09:10"))).toBe(false);
  });

  it("keeps the second of two doses half an hour apart", async () => {
    const { shows } = await medicationWith(
      [plan("09:00"), plan("09:30")],
      [{ slot: at("09:00"), taken: at("09:20") }],
    );
    expect(await shows(at("09:00"), at("09:25"))).toBe(false);
    expect(await shows(at("09:30"), at("09:25"))).toBe(true);
  });

  it("keeps the weekly dose when the daily one beside it is taken", async () => {
    const { shows } = await medicationWith(
      [weekly, plan("09:30")],
      [lastWeek, { slot: at("09:30"), taken: at("09:20") }],
    );
    expect(await shows(at("09:30"), at("09:25"))).toBe(false);
    expect(await shows(at("09:00"), at("09:25"))).toBe(true);
  });

  it("keeps a dose shown long before its time", async () => {
    const { shows } = await medicationWith([weekly], [lastWeek]);
    expect(await shows(at("09:00"), at("05:00"))).toBe(true);
  });
});
