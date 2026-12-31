/**
 * A skip answers the slot it is for. Beside a dose already taken it moved on
 * to the nearest free slot, so with two plans whose windows overlap it hid a
 * dose that was missed.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";

const { DOSE_LEDGER_MEDICATION_INCLUDE, loadDoseLedger } =
  await import("@/lib/medications/dose-state/ledger");
const { loadReminderSlots } =
  await import("@/lib/medications/scheduling/reminder-slots");

const TZ = "Europe/Berlin";
const at = (time: string) => new Date(`2026-07-01T${time}:00+02:00`);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

/** Two plans, 07:00 and 09:00, a skip at 08:50, read at `now`. */
async function afterSkip(taken: Date[], now: Date, changedAt?: Date) {
  const prisma = getPrismaClient();
  vi.setSystemTime(now);
  const user = await prisma.user.create({
    data: { username: "skips", email: "skips@example.test", timezone: TZ },
  });
  const medication = await prisma.medication.create({
    data: {
      userId: user.id,
      name: "Both",
      dose: "1",
      startsOn: new Date("2026-07-01T00:00:00Z"),
      createdAt: at("00:00"),
      schedules: {
        create: ["07:00", "09:00"].map((time) => ({
          windowStart: time,
          windowEnd: time,
          timesOfDay: [time],
        })),
      },
      ...(changedAt && {
        scheduleRevisions: {
          create: {
            validFrom: at("00:00"),
            validUntil: changedAt,
            payload: [{ windowStart: "08:50", windowEnd: "08:50" }],
          },
        },
      }),
      intakeEvents: {
        create: [
          ...taken.map((scheduledFor) => ({
            userId: user.id,
            scheduledFor,
            takenAt: new Date(scheduledFor.getTime() + 120_000),
          })),
          { userId: user.id, scheduledFor: at("08:50"), skipped: true },
        ],
      },
    },
    include: { ...DOSE_LEDGER_MEDICATION_INCLUDE, snooze: true },
  });
  const { rows } = await loadDoseLedger({
    medication,
    userId: user.id,
    userTz: TZ,
    from: at("00:00"),
    to: now,
    now,
  });
  const { answered } = await loadReminderSlots(prisma, medication, TZ, now);
  return {
    history: rows.map((r) => [r.kind, r.at, r.status]),
    answered: [...answered].filter((key) =>
      key.includes(String(at("09:00").getTime())),
    ).length,
  };
}

it("never moves on to another dose that was missed", async () => {
  const { history } = await afterSkip([at("09:00")], at("23:30"));
  expect(history).toEqual([
    ["slot", at("07:00"), "missed"],
    ["ad_hoc", at("08:50"), "ad_hoc"],
    ["slot", at("09:00"), "taken_on_time"],
  ]);
});

it("answers its own dose while that is open", async () => {
  const { history } = await afterSkip([], at("23:30"));
  expect(history).toEqual([
    ["slot", at("07:00"), "missed"],
    ["slot", at("09:00"), "skipped"],
  ]);
});

it("answers its own dose for the reminder worker too", async () => {
  expect((await afterSkip([], at("09:05"))).answered).toBe(1);
});

it("does not silence the next dose when the plan changed after it", async () => {
  const { answered } = await afterSkip([], at("09:05"), at("08:55"));
  expect(answered).toBe(0);
});
