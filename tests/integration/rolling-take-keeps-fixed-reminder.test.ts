/**
 * A tablet at a fixed time and an injection every N days after the last one, on
 * one medication. Taking the injection near the tablet's time must not silence
 * the tablet's reminder; taking the tablet does.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const dispatch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchNotification: dispatch,
}));
vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";

import { callRoute } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A time in Berlin, `day` days into July 2026. */
const at = (day: number, time: string) =>
  new Date(Date.parse(`2026-07-01T${time}:00+02:00`) + (day - 1) * DAY_MS);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  dispatch.mockReset().mockResolvedValue({
    dispatched: true,
    channelsAttempted: 1,
    channelsSucceeded: 1,
  });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

async function medication(injection: string, days: number, tablet: string) {
  vi.setSystemTime(at(1, "00:00"));
  const user = await makeUser({ timezone: "Europe/Berlin" });
  const auth = await makeSession(user);
  const plan = (time: string) => ({
    windowStart: time,
    windowEnd: time,
    timesOfDay: [time],
  });
  const { id } = await getPrismaClient().medication.create({
    data: {
      userId: user.id,
      name: "Tablet and injection",
      dose: "1",
      createdAt: at(1, "00:00"),
      startsOn: new Date("2026-07-01T00:00:00Z"),
      schedules: {
        create: [
          { ...plan(injection), rollingIntervalDays: days },
          plan(tablet),
        ],
      },
    },
  });
  const take = async (when: Date, body: object) => {
    vi.setSystemTime(when);
    const res = await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id },
      auth,
      body: { skipped: false, takenAt: when.toISOString(), ...body },
    });
    expect(res.status).toBe(201);
  };
  const isReminded = async (slot: Date) => {
    dispatch.mockClear();
    vi.setSystemTime(new Date(slot.getTime() + 5 * 60_000));
    await handleReminderCheck([]);
    return dispatch.mock.calls.some(
      ([sent]) =>
        new Date(sent.metadata.scheduledAt).getTime() === slot.getTime(),
    );
  };
  return { take, isReminded };
}

it.each([3, 7])(
  "the tablet is reminded after an injection taken early near it, every %i days",
  async (days) => {
    const { take, isReminded } = await medication("21:00", days, "18:30");
    const first = at(1, "21:00");
    await take(first, { scheduledFor: first.toISOString() });
    await take(at(1 + days, "18:20"), {
      forceSlotInstant: at(1 + days, "21:00").toISOString(),
    });
    expect(await isReminded(at(1 + days, "18:30"))).toBe(true);
  },
);

it.each([3, 7])(
  "the tablet at 23:30 is reminded after an injection at 00:30, every %i days",
  async (days) => {
    const { take, isReminded } = await medication("00:30", days, "23:30");
    for (const day of [1, 1 + days]) {
      const due = at(day, "00:30");
      await take(due, { scheduledFor: due.toISOString() });
      expect(await isReminded(at(day, "23:30"))).toBe(true);
    }
  },
);

it("the tablet taken is not reminded", async () => {
  const { take, isReminded } = await medication("21:00", 7, "18:30");
  const first = at(1, "21:00");
  await take(first, { scheduledFor: first.toISOString() });
  await take(at(8, "18:20"), { scheduledFor: at(8, "18:30").toISOString() });
  expect(await isReminded(at(8, "18:30"))).toBe(false);
});
