/**
 * v1.18.6 — safety-floor escalation push.
 *
 * Pins: null decision = no-op; a confirmed breach dispatches an URGENT
 * SYSTEM_ALERT; asymptomatic → Doctor copy, symptom-coupled → Emergency copy;
 * a recent ledger row de-dupes by reason; failures never throw; the ledger
 * anchor is stamped before dispatch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const findFirstMock = vi.fn();
const createMock = vi.fn();
const dispatchMock = vi.fn();
const userFindUniqueMock = vi.fn();
const claimMock = vi.fn();
const releaseMock = vi.fn();

const DELIVERED = {
  dispatched: true,
  channelsAttempted: 1,
  channelsSucceeded: 1,
};

vi.mock("@/lib/db", () => ({
  prisma: {
    user: {
      findUnique: (...a: unknown[]) => userFindUniqueMock(...a),
    },
    notificationEvent: {
      findFirst: (...a: unknown[]) => findFirstMock(...a),
      create: (...a: unknown[]) => createMock(...a),
    },
  },
}));

vi.mock("@/lib/logging/context", () => ({
  getEvent: () => ({ addMeta: vi.fn(), addWarning: vi.fn() }),
}));

vi.mock("@/lib/notifications/dispatch-localised", () => ({
  dispatchLocalisedNotification: (...a: unknown[]) => dispatchMock(...a),
}));

vi.mock("@/lib/notifications/reminder-dedup", () => ({
  claimNotificationEvent: (...a: unknown[]) => claimMock(...a),
  releaseNotificationEvent: (...a: unknown[]) => releaseMock(...a),
}));

import { collapseKey } from "@/lib/notifications/collapse-key";

import { notifySafetyFloor } from "../safety-floor-notify";
import type { SafetyFloorDecision } from "../safety-floors";

const bpHigh: SafetyFloorDecision = {
  kind: "BLOOD_PRESSURE",
  reason: "bp_hypertensive",
  tier: "severe",
  symptomCoupled: false,
  value: 188,
  diastolic: 122,
};
const glucoseLowSymptomatic: SafetyFloorDecision = {
  kind: "GLUCOSE",
  reason: "glucose_hypo_severe",
  tier: "severe",
  symptomCoupled: true,
  value: 48,
  diastolic: null,
};

beforeEach(() => {
  userFindUniqueMock.mockReset().mockResolvedValue({ managedProfileAt: null });
  findFirstMock.mockReset().mockResolvedValue(null);
  createMock.mockReset().mockResolvedValue({});
  dispatchMock.mockReset().mockResolvedValue(DELIVERED);
  releaseMock.mockReset().mockResolvedValue(undefined);
  claimMock.mockReset().mockResolvedValue(true);
});

afterEach(() => vi.clearAllMocks());

describe("notifySafetyFloor", () => {
  it("no-op when the decision is null", async () => {
    await notifySafetyFloor({ userId: "u1", decision: null });
    expect(dispatchMock).not.toHaveBeenCalled();
    expect(findFirstMock).not.toHaveBeenCalled();
  });

  it("dispatches an URGENT SYSTEM_ALERT with the asymptomatic Doctor copy", async () => {
    await notifySafetyFloor({ userId: "u1", decision: bpHigh });
    expect(dispatchMock).toHaveBeenCalledTimes(1);
    const opts = dispatchMock.mock.calls[0][0];
    expect(opts.urgent).toBe(true);
    expect(opts.eventType).toBe("SYSTEM_ALERT");
    expect(opts.userId).toBe("u1");
    expect(opts.titleKey).toBe("safety.floor.bpHighTitle");
    expect(opts.messageKey).toBe("safety.floor.bpHighDoctor");
    expect(opts.params).toEqual({ systolic: 188, diastolic: 122 });
    // Both rows of the reading: the diastolic value alone can raise it.
    expect(opts.metadata.url).toBe("/measurements");
  });

  it("uses the Emergency copy variant when symptom-coupled", async () => {
    await notifySafetyFloor({ userId: "u1", decision: glucoseLowSymptomatic });
    const opts = dispatchMock.mock.calls[0][0];
    expect(opts.messageKey).toBe("safety.floor.glucoseLowSevereEmergency");
    expect(opts.titleKey).toBe("safety.floor.glucoseLowSevereTitle");
    expect(opts.params).toEqual({ value: 48, unit: "mg/dL", threshold: 54 });
    expect(opts.metadata.url).toBe("/measurements?type=BLOOD_GLUCOSE");
  });

  it("converts the glucose value + threshold to the caller's display unit", async () => {
    await notifySafetyFloor({
      userId: "u1",
      decision: glucoseLowSymptomatic,
      glucoseUnit: "mmol/L",
    });
    const opts = dispatchMock.mock.calls[0][0];
    expect(opts.params).toEqual({ value: 2.7, unit: "mmol/L", threshold: 3 });
  });

  it("does not dispatch when a concurrent claimant owns the safety event", async () => {
    claimMock.mockResolvedValueOnce(false);
    await notifySafetyFloor({ userId: "u1", decision: bpHigh });
    expect(dispatchMock).not.toHaveBeenCalled();
    expect(claimMock).toHaveBeenCalledTimes(1);
  });

  it("claims the record event anchor (keyed by reason) before dispatching", async () => {
    await notifySafetyFloor({ userId: "u9", decision: bpHigh });
    expect(claimMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        recordUserId: "u9",
        eventType: "SYSTEM_ALERT",
        dedupKey: expect.stringContaining("bp_hypertensive"),
      }),
    );
  });

  it("keeps two floors apart on the device without naming either in the key", async () => {
    const keys: string[] = [];
    for (const decision of [bpHigh, glucoseLowSymptomatic]) {
      await notifySafetyFloor({ userId: "u9", decision });
      const opts = dispatchMock.mock.lastCall![0];
      keys.push(collapseKey({ ...opts, message: "m", recordUserId: "u9" }));
      expect(keys.at(-1)).not.toContain("u9");
      expect(keys.at(-1)).not.toContain(decision.reason);
    }
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("claims then admits an anchored Guardian fan-out for a managed profile", async () => {
    userFindUniqueMock.mockResolvedValueOnce({
      managedProfileAt: new Date("2026-08-06T00:00:00.000Z"),
    });

    await notifySafetyFloor({ userId: "managed-record", decision: bpHigh });

    expect(claimMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ recordUserId: "managed-record" }),
    );
    expect(dispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "managed-record",
        eventType: "SYSTEM_ALERT",
        managedFanoutEvent: "SAFETY_FLOOR_ALERT",
      }),
    );
  });

  it("never throws when dispatch fails", async () => {
    dispatchMock.mockRejectedValueOnce(new Error("boom"));
    await expect(
      notifySafetyFloor({ userId: "u1", decision: bpHigh }),
    ).resolves.toBeUndefined();
  });

  it.each([
    ["a channel failed", { channelsAttempted: 1, channelsResting: 0 }],
    ["every channel rests", { channelsAttempted: 0, channelsResting: 1 }],
  ])("gives its claim back when %s", async (_, counts) => {
    dispatchMock.mockResolvedValueOnce({
      dispatched: false,
      channelsSucceeded: 0,
      ...counts,
    });
    await notifySafetyFloor({ userId: "u1", decision: bpHigh });
    expect(releaseMock).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      recordUserId: "u1",
      eventType: "SYSTEM_ALERT",
      dedupKey: "safety_floor_push:bp_hypertensive",
    });
  });

  it("keeps its claim when delivered, and when no channel wants it", async () => {
    await notifySafetyFloor({ userId: "u1", decision: bpHigh });
    dispatchMock.mockResolvedValueOnce({
      dispatched: false,
      channelsAttempted: 0,
      channelsSucceeded: 0,
      channelsResting: 0,
    });
    await notifySafetyFloor({ userId: "u1", decision: bpHigh });
    expect(releaseMock).not.toHaveBeenCalled();
  });
});
