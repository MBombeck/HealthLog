/**
 * A dose that came due before the plan was changed is still asked for, and an
 * entry that names it answers it. The write looked for it only in the plan
 * that was in force then, stored an extra dose, and the list went on asking.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { PUT as medicationPUT } from "@/app/api/medications/[id]/route";
import { PUT as eventPUT } from "@/app/api/medications/[id]/intake/[eventId]/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { buildMedicationsList } from "@/lib/medications/list-read";
import { callRoute } from "../kit/call-route";
import { makeMedication, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const TZ = "Europe/Berlin";
/** A local time in July 2026. */
const at = (day: number, time: string) =>
  new Date(`2026-07-${String(day).padStart(2, "0")}T${time}:00+02:00`);
const plan = (time: string, rollingIntervalDays?: number) => ({
  windowStart: time,
  windowEnd: time,
  timesOfDay: [time],
  ...(rollingIntervalDays && { rollingIntervalDays }),
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

async function world(day: number, schedules: ReturnType<typeof plan>[]) {
  vi.setSystemTime(at(day, "00:00"));
  const user = await makeUser({ timezone: TZ });
  const auth = await makeSession(user);
  const { id } = await makeMedication(
    user,
    { startsOn: at(day, "02:00"), createdAt: at(day, "00:00") },
    schedules,
  );
  return {
    /** Records a take entered at `now`, for `named`; its row. */
    take: async (now: Date, named: Date | null, takenAt = now) => {
      vi.setSystemTime(now);
      const { status } = await callRoute(intakePOST, {
        method: "POST",
        route: "/api/medications/{id}/intake",
        params: { id },
        auth,
        body: {
          takenAt: takenAt.toISOString(),
          skipped: false,
          // Named for no dose: an extra one.
          ...(named
            ? { scheduledFor: named.toISOString() }
            : { extraDose: true }),
        },
      });
      expect(status).toBe(201);
      return getPrismaClient().medicationIntakeEvent.findFirstOrThrow({
        where: { medicationId: id, takenAt },
      });
    },
    change: async (now: Date, schedules: ReturnType<typeof plan>[]) => {
      vi.setSystemTime(now);
      const { status, body } = await callRoute(medicationPUT, {
        method: "PUT",
        route: "/api/medications/{id}",
        params: { id },
        auth,
        body: { schedules },
      });
      expect(status, JSON.stringify(body)).toBe(200);
    },
    assign: async (now: Date, eventId: string, slot: Date) => {
      vi.setSystemTime(now);
      const { status } = await callRoute(eventPUT, {
        method: "PUT",
        route: "/api/medications/{id}/intake/{eventId}",
        params: { id, eventId },
        auth,
        body: { forceSlotInstant: slot.toISOString() },
      });
      return status;
    },
    asked: async () => {
      const [listed] = await buildMedicationsList(user.id, TZ);
      return new Date(listed!.nextDueAt as string);
    },
  };
}

describe.each([
  ["another weekly plan", plan("20:00", 7), plan("21:00", 7)],
  ["a daily plan", plan("20:00"), plan("21:00")],
])("a weekly dose due at nine, %s changed at noon", (_, before, after) => {
  const due = at(8, "09:00");
  const later = at(8, "21:00");

  const changed = async () => {
    const w = await world(1, [plan("09:00", 7), before]);
    await w.take(at(1, "09:05"), at(1, "09:00"));
    for (let day = 1; day < (before.rollingIntervalDays ? 2 : 8); day++) {
      await w.take(at(day, "20:05"), at(day, "20:00"));
    }
    await w.change(at(8, "12:00"), [plan("09:00", 7), after]);
    vi.setSystemTime(at(8, "12:10"));
    expect(await w.asked()).toEqual(due);
    return w;
  };

  it.each([
    ["tapped", at(8, "12:10")],
    ["entered for the morning", at(8, "07:30")],
    ["entered for the evening before", at(7, "22:00")],
    ["entered for two days before", at(6, "09:00")],
  ])("is answered when %s", async (_how, takenAt) => {
    const w = await changed();
    await w.take(at(8, "12:10"), due, takenAt);
    expect(await w.asked()).toEqual(later);
  });

  it("can be given an extra take in the history", async () => {
    const w = await changed();
    const extra = await w.take(at(8, "15:00"), null);
    expect(await w.asked()).toEqual(due);
    expect(await w.assign(at(8, "15:05"), extra.id, due)).toBe(200);
    expect(await w.asked()).toEqual(later);
  });
});

it("counts a take from before the change for the dose after it", async () => {
  const w = await world(8, [plan("08:00", 7), plan("20:00", 14)]);
  await w.change(at(8, "06:02"), [plan("09:00", 14)]);
  await w.take(at(8, "06:06"), at(8, "09:00"), at(6, "05:06"));
  expect(await w.asked()).toEqual(at(20, "09:00"));
});
