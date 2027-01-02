/**
 * Dispatcher reliability tests (v1.4.15).
 *
 * Drives the dispatcher through the four critical state transitions:
 *  1. Hard reject (web-push 410) → auto-disable + audit log + no retry.
 *  2. Soft reject (web-push 429) → counter increments, channel stays
 *     enabled, `nextRetryAt` set per backoff schedule.
 *  3. 5th consecutive transient failure → auto-disable with reason
 *     `give_up_after_5_failures`.
 *  4. Channel in cooldown (`nextRetryAt > now`) → sender is NOT called.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    notificationChannel: {
      findMany: vi.fn(),
      update: vi.fn(),
      upsert: vi.fn(),
    },
    user: { findUnique: vi.fn(), count: vi.fn().mockResolvedValue(0) },
    // No APNs device rows: a medication reminder falls back to the account
    // rule, which is what these tests pin. Per-device delivery (#179) is
    // pinned in tests/integration/apns-dispatch.test.ts.
    device: { findMany: vi.fn(async () => []) },
    auditLog: { create: vi.fn() },
  },
}));

// Each notice here fails for the first time, so its failure counts.
vi.mock("@/lib/notifications/reminder-dedup", () => ({
  claimNotificationEvent: vi.fn(async () => true),
}));

vi.mock("@/lib/auth/audit", () => ({
  auditLog: vi.fn(async () => undefined),
}));

vi.mock("@/lib/crypto", () => ({
  encrypt: (s: string) => s,
  decrypt: (s: string) => s,
  deriveSubkey: () => Buffer.alloc(32, 7),
}));

vi.mock("@/lib/logging/context", () => ({
  getEvent: () => ({
    addWarning: vi.fn(),
    addMeta: vi.fn(),
    addExternalCall: vi.fn(),
    setError: vi.fn(),
  }),
}));

const sendViaTelegramMock = vi.fn();
const sendViaNtfyMock = vi.fn();
const sendViaWebPushMock = vi.fn();
const sendViaApnsMock = vi.fn();

vi.mock("@/lib/notifications/senders/telegram", () => ({
  sendViaTelegram: (...args: unknown[]) => sendViaTelegramMock(...args),
}));
vi.mock("@/lib/notifications/senders/ntfy", () => ({
  sendViaNtfy: (...args: unknown[]) => sendViaNtfyMock(...args),
}));
vi.mock("@/lib/notifications/senders/web-push", () => ({
  sendViaWebPush: (...args: unknown[]) => sendViaWebPushMock(...args),
}));
vi.mock("@/lib/notifications/senders/apns", () => ({
  sendViaApns: (...args: unknown[]) => sendViaApnsMock(...args),
}));

import { dispatchNotification } from "@/lib/notifications/dispatcher";
import { prisma } from "@/lib/db";
import { auditLog } from "@/lib/auth/audit";

type MockChannel = {
  id: string;
  userId: string;
  type: "TELEGRAM" | "NTFY" | "WEB_PUSH" | "APNS";
  enabled: boolean;
  config: string;
  consecutiveFailures: number;
  nextRetryAt: Date | null;
  webhookUnreachableAt: Date | null;
  webhookUnreachableReason: string | null;
  preferences: { eventType: string; enabled: boolean }[];
};

function makeChannel(over: Partial<MockChannel> = {}): MockChannel {
  return {
    id: "ch-1",
    userId: "u-1",
    type: "WEB_PUSH",
    enabled: true,
    config: JSON.stringify({}),
    consecutiveFailures: 0,
    nextRetryAt: null,
    webhookUnreachableAt: null,
    webhookUnreachableReason: null,
    preferences: [],
    ...over,
  };
}

/** The channel rows as the dispatcher's query returns them. */
function channelRows(...rows: Array<MockChannel & Record<string, unknown>>) {
  return rows as unknown as Awaited<
    ReturnType<typeof prisma.notificationChannel.findMany>
  >;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(prisma.user.findUnique).mockResolvedValue({
    managedProfileAt: null,
  } as never);
  // Default: every update returns a counter of 1 — individual tests
  // override the resolved value when they need to drive a specific
  // failure count (e.g. the "5th in a row" give-up test).
  (
    prisma.notificationChannel.update as unknown as ReturnType<typeof vi.fn>
  ).mockResolvedValue({ consecutiveFailures: 1 });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("dispatchNotification — hard reject (web-push 410)", () => {
  it("auto-disables the channel, writes audit, and does NOT retry", async () => {
    const channel = makeChannel({ type: "WEB_PUSH" });
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
      channel,
    ] as never);
    sendViaWebPushMock.mockResolvedValueOnce({
      ok: false,
      hardReject: true,
      statusCode: 410,
      reason: "web_push_410_gone",
    });

    await dispatchNotification({
      eventType: "SYSTEM_ALERT",
      userId: "u-1",
      title: "t",
      message: "m",
    });

    expect(sendViaWebPushMock).toHaveBeenCalledTimes(1);

    // Channel was auto-disabled with reason captured.
    const updateCalls = (
      prisma.notificationChannel.update as unknown as ReturnType<typeof vi.fn>
    ).mock.calls;
    const disablePayload = updateCalls.find(
      (c) => (c[0] as { data: { enabled?: boolean } }).data?.enabled === false,
    );
    expect(disablePayload).toBeTruthy();
    expect(
      (
        disablePayload?.[0] as {
          data: { disabledReason?: string };
        }
      ).data.disabledReason,
    ).toBe("web_push_410_gone");

    // Audit log entry written.
    expect(auditLog).toHaveBeenCalledWith(
      "notification.channel.auto_disabled",
      expect.objectContaining({
        userId: "u-1",
        details: expect.objectContaining({
          reason: "web_push_410_gone",
          kind: "hard_reject",
        }),
      }),
    );
  });
});

describe("dispatchNotification — soft reject (web-push 429)", () => {
  it("schedules backoff, increments counter, does NOT auto-disable", async () => {
    const channel = makeChannel({ type: "WEB_PUSH", consecutiveFailures: 0 });
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
      channel,
    ] as never);
    sendViaWebPushMock.mockResolvedValueOnce({
      ok: false,
      hardReject: false,
      statusCode: 429,
      reason: "web-push_429",
    });
    // First update (increment) returns counter=1.
    (prisma.notificationChannel.update as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ consecutiveFailures: 1 })
      .mockResolvedValue({});

    await dispatchNotification({
      eventType: "MEDICATION_REMINDER",
      userId: "u-1",
      title: "t",
      message: "m",
    });

    const updateCalls = (
      prisma.notificationChannel.update as unknown as ReturnType<typeof vi.fn>
    ).mock.calls;
    // No update payload sets enabled=false → channel stays enabled.
    const disablePayload = updateCalls.find(
      (c) => (c[0] as { data: { enabled?: boolean } }).data?.enabled === false,
    );
    expect(disablePayload).toBeUndefined();

    // A `nextRetryAt` was scheduled — channel is in cooldown until then.
    const cooldownPayload = updateCalls.find(
      (c) =>
        (c[0] as { data: { nextRetryAt?: Date } }).data?.nextRetryAt instanceof
        Date,
    );
    expect(cooldownPayload).toBeTruthy();

    // No "auto_disabled" audit was written for a transient failure.
    const audits = vi.mocked(auditLog).mock.calls;
    const autoDisabledAudits = audits.filter(
      (call) => call[0] === "notification.channel.auto_disabled",
    );
    expect(autoDisabledAudits).toHaveLength(0);
  });
});

describe("dispatchNotification — nobody to send to", () => {
  // Turning push off on the last browser deletes its subscription and leaves
  // the channel on. Counted as failures, the next five reminders switched the
  // channel off for good, and subscribing again later did not bring it back.
  // Not counted either, the jobs that retry until delivered asked again every
  // minute, and a watchdog read the attempt as an announced alert.
  it.each([
    ["WEB_PUSH", "web_push_no_subscriptions"],
    ["WEB_PUSH", "web_push_vapid_not_configured"],
    ["APNS", "apns_no_devices"],
    ["APNS", "apns_not_configured"],
  ] as const)(
    "%s answering %s rests the channel without counting a failure or an attempt",
    async (type, reason) => {
      vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
        {
          ...makeChannel({ type, consecutiveFailures: 4 }),
          createdAt: new Date(0),
          updatedAt: new Date(0),
          disabledReason: null,
          lastSuccessAt: null,
          lastFailureAt: null,
          lastFailureReason: null,
        },
      ]);
      const sender = type === "APNS" ? sendViaApnsMock : sendViaWebPushMock;
      sender.mockResolvedValueOnce({ ok: false, hardReject: false, reason });

      const outcome = await dispatchNotification({
        eventType: "MEDICATION_REMINDER",
        userId: "u-1",
        title: "t",
        message: "m",
      });

      expect(sender).toHaveBeenCalledTimes(1);
      expect(outcome).toEqual({
        dispatched: false,
        channelsAttempted: 0,
        channelsSucceeded: 0,
        channelsResting: 0,
      });
      expect(prisma.notificationChannel.update).toHaveBeenCalledTimes(1);
      const { data } = vi.mocked(prisma.notificationChannel.update).mock
        .calls[0][0] as { data: Record<string, unknown> };
      // The reason for the status screen and an hour's rest; the counter and
      // the switch stay as they were.
      expect(data).toEqual({
        lastFailureAt: expect.any(Date),
        lastFailureReason: reason,
        nextRetryAt: expect.any(Date),
      });
      expect(
        (data.nextRetryAt as Date).getTime() -
          (data.lastFailureAt as Date).getTime(),
      ).toBe(60 * 60 * 1000);
      expect(auditLog).not.toHaveBeenCalled();
    },
  );
});

describe("dispatchNotification — bounded APNs fallback", () => {
  it("continues to the next channel after an APNs timeout", async () => {
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
      makeChannel({ id: "apns", type: "APNS" }),
      makeChannel({ id: "ntfy", type: "NTFY" }),
    ] as never);
    sendViaApnsMock.mockResolvedValueOnce({
      ok: false,
      hardReject: false,
      reason: "apns_timeout",
    });
    sendViaNtfyMock.mockResolvedValueOnce({ ok: true });

    const result = await dispatchNotification({
      eventType: "MEDICATION_REMINDER",
      userId: "u-1",
      title: "t",
      message: "m",
    });

    expect(sendViaApnsMock).toHaveBeenCalledTimes(1);
    expect(sendViaNtfyMock).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      dispatched: true,
      channelsAttempted: 2,
      channelsSucceeded: 1,
    });
  });
});

/** An ntfy channel after four failures in a row, whose next send fails too. */
function fifthFailureAhead(): void {
  vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
    makeChannel({ type: "NTFY", consecutiveFailures: 4 }),
  ] as never);
  sendViaNtfyMock.mockResolvedValueOnce({
    ok: false,
    hardReject: false,
    statusCode: 503,
    reason: "ntfy_503",
  });
}

describe("dispatchNotification — give-up after 5 transient failures", () => {
  it("auto-disables on the 5th in-a-row failure", async () => {
    fifthFailureAhead();
    // Counter post-increment is 5 → trips MAX_CONSECUTIVE_FAILURES.
    (prisma.notificationChannel.update as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ consecutiveFailures: 5 })
      .mockResolvedValue({});

    await dispatchNotification({
      eventType: "MEDICATION_REMINDER",
      userId: "u-1",
      title: "t",
      message: "m",
    });

    // The give-up branch flipped enabled=false with the right reason.
    const updateCalls = (
      prisma.notificationChannel.update as unknown as ReturnType<typeof vi.fn>
    ).mock.calls;
    const giveUp = updateCalls.find(
      (c) =>
        (c[0] as { data: { disabledReason?: string } }).data?.disabledReason ===
        "give_up_after_5_failures",
    );
    expect(giveUp).toBeTruthy();
    expect((giveUp?.[0] as { data: { enabled?: boolean } }).data.enabled).toBe(
      false,
    );

    // Audit log entry written for give-up.
    expect(auditLog).toHaveBeenCalledWith(
      "notification.channel.auto_disabled",
      expect.objectContaining({
        userId: "u-1",
        details: expect.objectContaining({
          reason: "give_up_after_5_failures",
          kind: "transient_give_up",
        }),
      }),
    );
  });
});

describe("dispatchNotification — a notice told again until it arrives", () => {
  it.each(["SYSTEM_ALERT", "BACKUP_HEALTH"] as const)(
    "keeps a failed %s out of the count that switches the channel off",
    async (eventType) => {
      fifthFailureAhead();

      const result = await dispatchNotification({
        eventType,
        userId: "u-1",
        title: "t",
        message: "m",
      });

      expect(result).toMatchObject({
        channelsAttempted: 1,
        channelsSucceeded: 0,
      });
      const writes = vi
        .mocked(prisma.notificationChannel.update)
        .mock.calls.map(([args]) => args.data);
      expect(writes).toEqual([
        { lastFailureAt: expect.any(Date), lastFailureReason: "ntfy_503" },
      ]);
    },
  );
});

describe("dispatchNotification: an outage of the push service", () => {
  it("rests the channel briefly, counts nothing and never switches it off", async () => {
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
      {
        ...makeChannel({ type: "WEB_PUSH", consecutiveFailures: 4 }),
        createdAt: new Date(0),
        updatedAt: new Date(0),
        disabledReason: null,
        lastSuccessAt: null,
        lastFailureAt: null,
        lastFailureReason: null,
      },
    ]);
    sendViaWebPushMock.mockResolvedValueOnce({
      ok: false,
      hardReject: false,
      statusCode: 503,
      reason: "web-push_503",
      serviceOutage: true,
    });
    (
      prisma.notificationChannel.update as unknown as ReturnType<typeof vi.fn>
    ).mockResolvedValue({ consecutiveFailures: 5 });

    await dispatchNotification({
      eventType: "MEDICATION_REMINDER",
      userId: "u-1",
      title: "t",
      message: "m",
    });

    expect(prisma.notificationChannel.update).toHaveBeenCalledTimes(1);
    const { data } = vi.mocked(prisma.notificationChannel.update).mock
      .calls[0][0] as { data: Record<string, unknown> };
    expect(data).toEqual({
      lastFailureAt: expect.any(Date),
      lastFailureReason: "web-push_503",
      nextRetryAt: expect.any(Date),
    });
    expect(
      (data.nextRetryAt as Date).getTime() -
        (data.lastFailureAt as Date).getTime(),
    ).toBe(30_000);
    expect(auditLog).not.toHaveBeenCalled();
  });
});

describe("dispatchNotification — cooldown skip", () => {
  it("does NOT call the sender when nextRetryAt is in the future", async () => {
    const channel = makeChannel({
      type: "NTFY",
      nextRetryAt: new Date(Date.now() + 60_000),
    });
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
      channel,
    ] as never);

    await dispatchNotification({
      eventType: "SYSTEM_ALERT",
      userId: "u-1",
      title: "t",
      message: "m",
    });

    expect(sendViaNtfyMock).not.toHaveBeenCalled();
    expect(sendViaWebPushMock).not.toHaveBeenCalled();
    expect(sendViaTelegramMock).not.toHaveBeenCalled();
    // No update / audit when channel is in cooldown.
    expect(prisma.notificationChannel.update).not.toHaveBeenCalled();
    expect(auditLog).not.toHaveBeenCalled();
  });

  it("DOES call the sender when nextRetryAt is in the past", async () => {
    const channel = makeChannel({
      type: "NTFY",
      nextRetryAt: new Date(Date.now() - 60_000),
    });
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
      channel,
    ] as never);
    sendViaNtfyMock.mockResolvedValueOnce({ ok: true });

    await dispatchNotification({
      eventType: "SYSTEM_ALERT",
      userId: "u-1",
      title: "t",
      message: "m",
    });

    expect(sendViaNtfyMock).toHaveBeenCalledTimes(1);
    // Success path resets the counter + clears nextRetryAt.
    const updateCalls = (
      prisma.notificationChannel.update as unknown as ReturnType<typeof vi.fn>
    ).mock.calls;
    const success = updateCalls.find(
      (c) =>
        (c[0] as { data: { lastSuccessAt?: Date } }).data
          ?.lastSuccessAt instanceof Date,
    );
    expect(success).toBeTruthy();
  });
});

describe("dispatchNotification — per-event default policy (v1.4.25 W16c)", () => {
  it("PERSONAL_RECORD defaults OFF when no preference row exists", async () => {
    const channel = makeChannel({
      type: "NTFY",
      config: JSON.stringify({
        serverUrl: "https://ntfy.example",
        topic: "t",
      }),
      preferences: [],
    });
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
      channel,
    ] as never);

    await dispatchNotification({
      eventType: "PERSONAL_RECORD",
      userId: "u-1",
      title: "PR",
      message: "Best ever",
    });

    // No row → opt-in for this event type → sender NOT called.
    expect(sendViaNtfyMock).not.toHaveBeenCalled();
  });

  it("PERSONAL_RECORD fires when the user has explicitly opted in", async () => {
    const channel = makeChannel({
      type: "NTFY",
      config: JSON.stringify({
        serverUrl: "https://ntfy.example",
        topic: "t",
      }),
      preferences: [{ eventType: "PERSONAL_RECORD", enabled: true }],
    });
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
      channel,
    ] as never);
    sendViaNtfyMock.mockResolvedValueOnce({ ok: true });

    await dispatchNotification({
      eventType: "PERSONAL_RECORD",
      userId: "u-1",
      title: "PR",
      message: "Best ever",
    });

    expect(sendViaNtfyMock).toHaveBeenCalledTimes(1);
  });

  it("legacy events (MEDICATION_REMINDER) still default ON when no row exists", async () => {
    const channel = makeChannel({
      type: "NTFY",
      config: JSON.stringify({
        serverUrl: "https://ntfy.example",
        topic: "t",
      }),
      preferences: [],
    });
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
      channel,
    ] as never);
    sendViaNtfyMock.mockResolvedValueOnce({ ok: true });

    await dispatchNotification({
      eventType: "MEDICATION_REMINDER",
      userId: "u-1",
      title: "Reminder",
      message: "Take it",
    });

    expect(sendViaNtfyMock).toHaveBeenCalledTimes(1);
  });

  // v1.36.x — the delegated-dose event goes the other way from
  // PERSONAL_RECORD: ON without a row, because the owner invited the person
  // whose action produces it. Both positions of the preference are asserted,
  // so "default ON" cannot be true only because the dispatcher ignores the
  // event entirely.
  it("SHARED_RECORD_INTAKE defaults ON when no preference row exists", async () => {
    const channel = makeChannel({
      type: "NTFY",
      config: JSON.stringify({
        serverUrl: "https://ntfy.example",
        topic: "t",
      }),
      preferences: [],
    });
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
      channel,
    ] as never);
    sendViaNtfyMock.mockResolvedValueOnce({ ok: true });

    await dispatchNotification({
      eventType: "SHARED_RECORD_INTAKE",
      userId: "u-1",
      title: "Wren marked a dose",
      message: "Ramipril: marked as taken by Wren.",
    });

    expect(sendViaNtfyMock).toHaveBeenCalledTimes(1);
  });

  it("SHARED_RECORD_INTAKE is suppressed by an explicit per-channel opt-out", async () => {
    const channel = makeChannel({
      type: "NTFY",
      config: JSON.stringify({
        serverUrl: "https://ntfy.example",
        topic: "t",
      }),
      preferences: [{ eventType: "SHARED_RECORD_INTAKE", enabled: false }],
    });
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
      channel,
    ] as never);

    await dispatchNotification({
      eventType: "SHARED_RECORD_INTAKE",
      userId: "u-1",
      title: "Wren marked a dose",
      message: "Ramipril: marked as taken by Wren.",
    });

    expect(sendViaNtfyMock).not.toHaveBeenCalled();
  });
});

describe("dispatchNotification — MOOD_REMINDER single source of truth (v1.7.0)", () => {
  it("delivers when the card is on and no per-event preference row exists", async () => {
    const channel = makeChannel({
      type: "NTFY",
      config: JSON.stringify({
        serverUrl: "https://ntfy.example",
        topic: "t",
      }),
      preferences: [],
    });
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
      channel,
    ] as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      moodReminderEnabled: true,
    } as never);
    sendViaNtfyMock.mockResolvedValueOnce({ ok: true });

    await dispatchNotification({
      eventType: "MOOD_REMINDER",
      userId: "u-1",
      title: "Mood",
      message: "How are you feeling?",
    });

    // Card on + no pref row → delivered (the old double opt-in dropped it).
    expect(sendViaNtfyMock).toHaveBeenCalledTimes(1);
  });

  it("suppresses when the user has an explicit per-event opt-out", async () => {
    const channel = makeChannel({
      type: "NTFY",
      config: JSON.stringify({
        serverUrl: "https://ntfy.example",
        topic: "t",
      }),
      preferences: [{ eventType: "MOOD_REMINDER", enabled: false }],
    });
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
      channel,
    ] as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      moodReminderEnabled: true,
    } as never);

    await dispatchNotification({
      eventType: "MOOD_REMINDER",
      userId: "u-1",
      title: "Mood",
      message: "How are you feeling?",
    });

    // Card on but an explicit opt-out row → still suppressed.
    expect(sendViaNtfyMock).not.toHaveBeenCalled();
  });

  it("suppresses when the card is off", async () => {
    const channel = makeChannel({
      type: "NTFY",
      config: JSON.stringify({
        serverUrl: "https://ntfy.example",
        topic: "t",
      }),
      preferences: [],
    });
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
      channel,
    ] as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      moodReminderEnabled: false,
    } as never);

    await dispatchNotification({
      eventType: "MOOD_REMINDER",
      userId: "u-1",
      title: "Mood",
      message: "How are you feeling?",
    });

    // Card off → no delivery.
    expect(sendViaNtfyMock).not.toHaveBeenCalled();
  });
});

describe("dispatchNotification — an event only the iPhone can take", () => {
  it("goes to APNs and to no other channel", async () => {
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce(
      channelRows(
        makeChannel({ id: "apns", type: "APNS" }),
        makeChannel({ id: "ntfy", type: "NTFY" }),
        makeChannel({ id: "web", type: "WEB_PUSH" }),
      ),
    );
    sendViaApnsMock.mockResolvedValueOnce({ ok: true });
    const outcome = await dispatchNotification({
      eventType: "EMERGENCY_CARD_WALLET_READY",
      userId: "u-1",
      title: "t",
      message: "Add it to Apple Wallet on this iPhone.",
    });
    expect(outcome).toMatchObject({ dispatched: true, channelsAttempted: 1 });
    expect(sendViaNtfyMock).not.toHaveBeenCalled();
    expect(sendViaWebPushMock).not.toHaveBeenCalled();
  });
});

describe("dispatchNotification — a resting channel", () => {
  it.each([
    ["after a failure, as a delivery still owed", "ntfy_503", 1],
    ["for want of a recipient, as nobody to tell", "apns_no_devices", 0],
  ])("is counted %s", async (_, lastFailureReason, channelsResting) => {
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce(
      channelRows({
        ...makeChannel({
          type: "NTFY",
          nextRetryAt: new Date(Date.now() + 60_000),
        }),
        lastFailureReason,
      }),
    );
    const outcome = await dispatchNotification({
      eventType: "SYSTEM_ALERT",
      userId: "u-1",
      title: "t",
      message: "m",
    });
    expect(outcome).toEqual({
      dispatched: false,
      channelsAttempted: 0,
      channelsSucceeded: 0,
      channelsResting,
    });
  });
});

describe("dispatchNotification — Telegram hard reject", () => {
  it("auto-disables on 'chat not found'", async () => {
    const channel = makeChannel({
      type: "TELEGRAM",
      config: JSON.stringify({ botToken: "t", chatId: "c" }),
    });
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
      channel,
    ] as never);
    sendViaTelegramMock.mockResolvedValueOnce({
      ok: false,
      hardReject: true,
      reason: "telegram_chat_not_found",
      message: "Bad Request: chat not found",
    });

    await dispatchNotification({
      eventType: "SYSTEM_ALERT",
      userId: "u-1",
      title: "t",
      message: "m",
    });

    expect(auditLog).toHaveBeenCalledWith(
      "notification.channel.auto_disabled",
      expect.objectContaining({
        details: expect.objectContaining({
          reason: "telegram_chat_not_found",
          kind: "hard_reject",
        }),
      }),
    );
  });
});

describe("dispatchNotification — config parse/decrypt failure is a hard reject", () => {
  it("malformed channel config auto-disables on first occurrence (not after 5 transient ticks)", async () => {
    const channel = makeChannel({
      type: "NTFY",
      // Not valid JSON → JSON.parse throws in sendToChannel.
      config: "{ this is not json",
    });
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
      channel,
    ] as never);

    await dispatchNotification({
      eventType: "SYSTEM_ALERT",
      userId: "u-1",
      title: "t",
      message: "m",
    });

    // The sender is never reached on a parse failure.
    expect(sendViaNtfyMock).not.toHaveBeenCalled();

    // Channel auto-disabled immediately with the precise parse reason —
    // NOT the misleading `give_up_after_5_failures`.
    const updateCalls = (
      prisma.notificationChannel.update as unknown as ReturnType<typeof vi.fn>
    ).mock.calls;
    const disablePayload = updateCalls.find(
      (c) => (c[0] as { data: { enabled?: boolean } }).data?.enabled === false,
    );
    expect(disablePayload).toBeTruthy();
    expect(
      (disablePayload?.[0] as { data: { disabledReason?: string } }).data
        .disabledReason,
    ).toBe("ntfy_config_parse_failed");

    // It is logged as a hard reject, not a transient give-up.
    expect(auditLog).toHaveBeenCalledWith(
      "notification.channel.auto_disabled",
      expect.objectContaining({
        details: expect.objectContaining({
          reason: "ntfy_config_parse_failed",
          kind: "hard_reject",
        }),
      }),
    );
  });

  it("a genuine transient failure still takes the transient path (stays enabled, backoff set)", async () => {
    const channel = makeChannel({
      type: "NTFY",
      config: JSON.stringify({ serverUrl: "https://ntfy.example", topic: "t" }),
      consecutiveFailures: 0,
    });
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
      channel,
    ] as never);
    sendViaNtfyMock.mockResolvedValueOnce({
      ok: false,
      hardReject: false,
      statusCode: 503,
      reason: "ntfy_503",
    });
    (prisma.notificationChannel.update as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ consecutiveFailures: 1 })
      .mockResolvedValue({});

    await dispatchNotification({
      eventType: "MEDICATION_REMINDER",
      userId: "u-1",
      title: "t",
      message: "m",
    });

    const updateCalls = (
      prisma.notificationChannel.update as unknown as ReturnType<typeof vi.fn>
    ).mock.calls;
    // No enabled=false update → channel stays enabled, backoff scheduled.
    const disablePayload = updateCalls.find(
      (c) => (c[0] as { data: { enabled?: boolean } }).data?.enabled === false,
    );
    expect(disablePayload).toBeUndefined();
    const cooldownPayload = updateCalls.find(
      (c) =>
        (c[0] as { data: { nextRetryAt?: Date } }).data?.nextRetryAt instanceof
        Date,
    );
    expect(cooldownPayload).toBeTruthy();
  });
});

describe("dispatchNotification — reminders reach Web Push without APNs", () => {
  it("a PWA-only self-hoster (WEB_PUSH channel, no APNS) still gets MEDICATION_REMINDER", async () => {
    const channel = makeChannel({ type: "WEB_PUSH" });
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
      channel,
    ] as never);
    sendViaWebPushMock.mockResolvedValueOnce({ ok: true });

    const outcome = await dispatchNotification({
      eventType: "MEDICATION_REMINDER",
      userId: "u-1",
      title: "Time for your dose",
      message: "Ramipril 5mg",
      metadata: { webPushTag: "med:med-1:2026-06-18T07:00:00.000Z" },
    });

    expect(sendViaWebPushMock).toHaveBeenCalledTimes(1);
    expect(outcome.dispatched).toBe(true);
    expect(outcome.channelsSucceeded).toBe(1);
  });

  it("MEASUREMENT_REMINDER and MEDICATION_LOW_STOCK also reach Web Push", async () => {
    for (const eventType of [
      "MEASUREMENT_REMINDER",
      "MEDICATION_LOW_STOCK",
    ] as const) {
      vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
        makeChannel({ type: "WEB_PUSH" }),
      ] as never);
      sendViaWebPushMock.mockResolvedValueOnce({ ok: true });

      const outcome = await dispatchNotification({
        eventType,
        userId: "u-1",
        title: "t",
        message: "m",
      });
      expect(outcome.dispatched).toBe(true);
    }
  });
});

describe("dispatchNotification — a security alert reaches every channel", () => {
  // Over the relay an alert lives 15 minutes (`RELAY_CLASS_LIFETIME_S`), so a
  // phone that is offline longer never sees a security alert there. The
  // dispatcher fans out rather than stopping at the first channel that took
  // it, so the same alert also goes to every other channel the person set up
  // (`docs/integrations/push-relay.md`, "When the relay is down").
  it("sends SECURITY_ALERT on after the APNs leg succeeded", async () => {
    const rows: MockChannel[] = [
      makeChannel({ id: "ch-apns", type: "APNS" }),
      makeChannel({ id: "ch-tg", type: "TELEGRAM" }),
      makeChannel({ id: "ch-ntfy", type: "NTFY" }),
      makeChannel({ id: "ch-wp", type: "WEB_PUSH" }),
    ];
    vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce(
      rows as unknown as Awaited<
        ReturnType<typeof prisma.notificationChannel.findMany>
      >,
    );
    sendViaApnsMock.mockResolvedValueOnce({ ok: true });
    sendViaTelegramMock.mockResolvedValueOnce({ ok: true });
    sendViaNtfyMock.mockResolvedValueOnce({ ok: true });
    sendViaWebPushMock.mockResolvedValueOnce({ ok: true });

    const outcome = await dispatchNotification({
      eventType: "SECURITY_ALERT",
      userId: "u-1",
      title: "New sign-in",
      message: "A new device signed in to your account.",
      metadata: { securityKind: "new_device" },
      urgent: true,
    });

    expect(sendViaApnsMock).toHaveBeenCalledTimes(1);
    expect(sendViaTelegramMock).toHaveBeenCalledTimes(1);
    expect(sendViaNtfyMock).toHaveBeenCalledTimes(1);
    expect(sendViaWebPushMock).toHaveBeenCalledTimes(1);
    expect(outcome.channelsSucceeded).toBe(4);
  });
});

describe("dispatchNotification — a send-only Telegram channel", () => {
  it.each([
    [new Date("2026-12-14T08:00:00Z"), true],
    [null, false],
  ])(
    "hands the sender sendOnly from the channel's webhook mark (%s)",
    async (webhookUnreachableAt, sendOnly) => {
      vi.mocked(prisma.notificationChannel.findMany).mockResolvedValueOnce([
        makeChannel({
          id: "ch-tg",
          type: "TELEGRAM",
          config: JSON.stringify({ botToken: "t", chatId: "c" }),
          webhookUnreachableAt,
        }),
      ] as unknown as Awaited<
        ReturnType<typeof prisma.notificationChannel.findMany>
      >);
      sendViaTelegramMock.mockResolvedValueOnce({ ok: true });

      await dispatchNotification({
        eventType: "MEDICATION_REMINDER",
        userId: "u-1",
        title: "Reminder",
        message: "Take it",
      });

      expect(sendViaTelegramMock).toHaveBeenCalledTimes(1);
      expect(sendViaTelegramMock.mock.calls[0][2]).toEqual({ sendOnly });
    },
  );
});
