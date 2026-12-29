import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import type { BpHomeWeekView } from "@/lib/bp-home-week/rule";

const h = vi.hoisted(() => ({ read: vi.fn(), claim: vi.fn() }));
vi.mock("@/lib/bp-home-week/read", () => ({ readBpHomeWeek: h.read }));
vi.mock("@/lib/notifications/reminder-dedup", () => ({
  claimNotificationEvent: h.claim,
}));
vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchNotification: vi.fn(),
}));

import {
  buildBpWeekReminderPayload,
  runBpHomeWeekReminderTick,
} from "@/lib/bp-home-week/reminder";
import { apnsCategoryFor } from "@/lib/notifications/senders/ios-metadata";
import { hasClientManagedApnsGate } from "@/lib/notifications/client-managed-apns";

const WEEK = {
  id: "w1",
  userId: "u1",
  startDay: new Date("2027-01-04T00:00:00.000Z"),
  plannedDays: 7,
  timeZone: "Europe/Berlin",
  morningHour: 7,
  eveningHour: 20,
  reminders: true,
  cancelledAt: null,
  createdAt: new Date("2027-01-03T18:00:00.000Z"),
  updatedAt: new Date("2027-01-03T18:00:00.000Z"),
  user: { locale: "en", timezone: "Europe/Berlin" },
};

const release = vi.fn().mockResolvedValue({ count: 1 });
const client = (weeks: unknown[] = [WEEK]) =>
  ({
    bpHomeWeek: { findMany: vi.fn().mockResolvedValue(weeks) },
    notificationEvent: { deleteMany: release },
  }) as unknown as PrismaClient;

function stateIs(state: string, status = "active") {
  h.read.mockImplementation(
    async () =>
      ({
        status,
        days: Array.from({ length: 7 }, (_, i) => ({
          day: `2027-01-${String(4 + i).padStart(2, "0")}`,
          dayIndex: i + 1,
          morning: { state, readings: [] },
          evening: { state, readings: [] },
        })),
      }) as unknown as BpHomeWeekView,
  );
}

const sent = (dispatched = true, channelsAttempted = 1) =>
  vi.fn().mockResolvedValue({ dispatched, channelsAttempted });
/** 07:06 in Berlin, the tick's minute. */
const MORNING = new Date("2027-01-05T06:06:00.000Z");
const EVENING = new Date("2027-01-05T19:06:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  h.claim.mockResolvedValue(true);
  stateIs("open");
});

describe("the two reminders a day", () => {
  it.each([
    ["morning", MORNING],
    ["evening", EVENING],
  ])("goes out in the %s hour with its own category", async (slot, now) => {
    const dispatch = sent();
    const summary = await runBpHomeWeekReminderTick(client(), now, {
      dispatch,
    });
    expect(summary.dispatched).toBe(1);
    const payload = dispatch.mock.calls[0][0];
    expect(payload).toMatchObject({
      eventType: "MEASUREMENT_REMINDER",
      userId: "u1",
      suppressActions: true,
      apnsCategory: "BP_HOME_WEEK",
      metadata: {
        bpHomeWeekId: "w1",
        bpHomeWeekSlot: slot,
        url: "/insights/blood-pressure",
      },
    });
    expect(payload.metadata).not.toHaveProperty("reminderId");
    expect(h.claim).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        dedupKey: `bp-home-week:w1:2027-01-05:${slot}`,
      }),
    );
  });

  it.each(["complete", "one", "missed", "upcoming"])(
    "stays quiet while the window is %s, and claims nothing",
    async (state) => {
      stateIs(state);
      const dispatch = sent();
      await runBpHomeWeekReminderTick(client(), MORNING, { dispatch });
      expect(dispatch).not.toHaveBeenCalled();
      expect(h.claim).not.toHaveBeenCalled();
    },
  );

  it("sends nothing in another hour, without reminders, or once over", async () => {
    const dispatch = sent();
    await runBpHomeWeekReminderTick(
      client(),
      new Date("2027-01-05T09:06:00.000Z"),
      { dispatch },
    );
    await runBpHomeWeekReminderTick(
      client([{ ...WEEK, reminders: false }]),
      MORNING,
      { dispatch },
    );
    stateIs("open", "completed");
    await runBpHomeWeekReminderTick(client(), MORNING, { dispatch });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("sends once a window: a claimed one is not sent again", async () => {
    h.claim.mockResolvedValue(false);
    const dispatch = sent();
    const summary = await runBpHomeWeekReminderTick(client(), MORNING, {
      dispatch,
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(summary.skippedAlreadyClaimed).toBe(1);
  });

  it("gives the claim back when no channel took it", async () => {
    await runBpHomeWeekReminderTick(client(), MORNING, {
      dispatch: sent(false),
    });
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("reminds for the newest week alone", async () => {
    const older = {
      ...WEEK,
      id: "w0",
      startDay: new Date("2026-12-29T00:00:00.000Z"),
    };
    const dispatch = sent();
    await runBpHomeWeekReminderTick(client([WEEK, older]), MORNING, {
      dispatch,
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("asks for two readings and names no value", () => {
    expect(buildBpWeekReminderPayload("en", "morning")).toEqual({
      title: "Morning blood pressure",
      message: "Time for two readings, one minute apart",
    });
  });
});

describe("the push category", () => {
  const base = { eventType: "MEASUREMENT_REMINDER", suppressActions: true };
  it("is the named one, never beside a Guardian or in discreet mode", () => {
    const week = { ...base, apnsCategory: "BP_HOME_WEEK" };
    expect(apnsCategoryFor(week, false)).toBe("BP_HOME_WEEK");
    expect(apnsCategoryFor(week, true)).toBeUndefined();
    expect(apnsCategoryFor({ ...week, discreet: true }, false)).toBeUndefined();
  });
  it("leaves every other push as it was", () => {
    expect(apnsCategoryFor(base, false)).toBeUndefined();
    expect(apnsCategoryFor({ eventType: "SYSTEM_ALERT" }, false)).toBe(
      "SYSTEM_ALERT",
    );
    expect(
      apnsCategoryFor(
        { eventType: "CYCLE_PERIOD_SOON", discreet: true },
        false,
      ),
    ).toBe("REMINDER");
  });
  it("is not held back by the app's own reminder switch", () => {
    expect(
      hasClientManagedApnsGate("MEASUREMENT_REMINDER", { bpHomeWeekId: "w1" }),
    ).toBe(false);
    expect(
      hasClientManagedApnsGate("MEASUREMENT_REMINDER", { reminderId: "r1" }),
    ).toBe(true);
  });
});
