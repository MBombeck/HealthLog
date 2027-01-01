import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

// --- Module-boundary mocks must come before importing the route. ---

// No move to another time zone; `take-after-a-move.test.ts` has them.
vi.mock("@/lib/medications/scheduling/take-before-move", () => ({
  takeBeforeMove: async () => null,
}));
// Reads the plan from the database; `telegram-extra-dose-reply.test.ts` has it.
vi.mock("@/lib/telegram-extra-dose", () => ({
  extraDoseReply: async () => null,
}));
vi.mock("@/lib/api-handler", () => ({
  apiHandler: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    medicationScheduleRevision: { findMany: async () => [] },
    medicationSchedule: {
      count: async (q: { where: { scheduleType: unknown } }) =>
        q.where.scheduleType === "PRN" ? 0 : 1,
    },
    user: { findFirst: vi.fn() },
    medication: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
    medicationIntakeReplacedOutcome: { findFirst: vi.fn(), create: vi.fn() },
    medicationInventoryItem: {},
    medicationIntakeEvent: {
      findUnique: vi.fn(),
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
    telegramReminderMessage: {
      deleteMany: vi.fn(),
      findFirst: vi.fn(),
    },
    telegramScheduledDeletion: {
      createMany: vi.fn(),
    },
    telegramPromptContext: {
      create: vi.fn(),
      findUnique: vi.fn(),
      delete: vi.fn(),
    },
    notificationEvent: {
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    measurementReminder: {
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/mood/create-from-telegram", () => ({
  logTelegramMood: vi.fn(),
  attachTelegramMoodNote: vi.fn(),
}));

vi.mock("@/lib/telegram-cleanup", () => ({
  scheduleTelegramAutoDelete: vi.fn().mockResolvedValue(undefined),
  TELEGRAM_AUTO_DELETE_DELAY_MS: 30 * 60 * 1000,
}));

vi.mock("@/lib/measurement-reminders/satisfy", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/measurement-reminders/satisfy")
  >()),
  satisfyReminder: vi.fn().mockResolvedValue({ satisfied: true }),
}));

vi.mock("@/lib/crypto", () => ({
  decrypt: vi.fn((value: string) => `decrypted:${value}`),
}));

vi.mock("@/lib/telegram", () => ({
  answerTelegramCallbackQuery: vi.fn().mockResolvedValue(undefined),
  deleteMessage: vi.fn().mockResolvedValue(undefined),
  sendTelegramMessage: vi.fn().mockResolvedValue({ messageId: 999, ok: true }),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(),
  rateLimitHeaders: vi.fn(() => ({})),
}));

vi.mock("@/lib/logging/context", () => ({
  annotate: vi.fn(),
  getEvent: vi.fn(() => ({
    setAuth: vi.fn(),
    addWarning: vi.fn(),
  })),
}));

vi.mock("@/lib/medications/inventory/consumption", () => ({
  consumeForIntake: vi.fn().mockResolvedValue(undefined),
  restoreForIntake: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/cache/invalidate", () => ({
  invalidateUserMedications: vi.fn(),
}));

vi.mock("@/lib/medications/dose-day-refresh", () => ({
  refreshDoseSlot: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/modules/gate", () => ({ isModuleEnabled: vi.fn() }));

import { POST, GET } from "../route";
import { decrypt } from "@/lib/crypto";
import { prisma } from "@/lib/db";
import { invalidateUserMedications } from "@/lib/cache/invalidate";
import {
  answerTelegramCallbackQuery,
  deleteMessage,
  sendTelegramMessage,
} from "@/lib/telegram";
import { checkRateLimit } from "@/lib/rate-limit";
import { telegramWebhookSecret } from "@/lib/telegram-webhook-secret";
import {
  logTelegramMood,
  attachTelegramMoodNote,
} from "@/lib/mood/create-from-telegram";
import { scheduleTelegramAutoDelete } from "@/lib/telegram-cleanup";
import { satisfyReminder } from "@/lib/measurement-reminders/satisfy";
import { isModuleEnabled } from "@/lib/modules/gate";

const ORIGINAL_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET;

const TG_USER = {
  id: "user-1",
  telegramBotToken: "ENC(token-blob)",
  locale: "en",
  timezone: "Europe/Berlin",
};

const MEDICATION = { id: "med-1", name: "Ramipril" };

/**
 * The slot-attribution load (`loadAttributeMedication`) selects the full
 * schedule projection (distinguishable by `select.schedules`); every other
 * `medication.findFirst` in the webhook wants the bare id/name shape. The
 * default projection carries no schedules, so the generic dispatch tests
 * exercise the ad-hoc (standalone create) path unchanged. The dose lookup
 * (`findTelegramDoseMedication`) reads every match by id or name through
 * `findMany`; a list read (no id, no name) finds nothing unless a test says.
 */
function wireMedicationFindFirst(
  schedules: unknown[] = [],
  scheduleRevisions: unknown[] = [],
  medication: Record<string, unknown> = MEDICATION,
) {
  const planned = {
    id: "med-1",
    startsOn: null,
    endsOn: null,
    oneShot: false,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    schedules,
    scheduleRevisions,
    pauseEras: [],
  };
  vi.mocked(prisma.medication.findFirst).mockImplementation(((args: {
    select?: Record<string, unknown>;
  }) => {
    if (args?.select && "schedules" in args.select) {
      return Promise.resolve(planned);
    }
    return Promise.resolve(medication);
  }) as never);
  vi.mocked(prisma.medication.findMany).mockImplementation(((args: {
    where?: Record<string, unknown>;
  }) =>
    Promise.resolve(
      // Read with `active: true`: every row returned has its switch on.
      args?.where && ("id" in args.where || "name" in args.where)
        ? [{ active: true, ...planned, ...medication }]
        : [],
    )) as never);
}

beforeEach(() => {
  vi.resetAllMocks();
  process.env.TELEGRAM_WEBHOOK_SECRET = "sekret";
  vi.mocked(checkRateLimit).mockResolvedValue({
    allowed: true,
    remaining: 120,
    resetAt: Date.now() + 60_000,
  } as never);
  vi.mocked(prisma.user.findFirst).mockResolvedValue(TG_USER as never);
  vi.mocked(isModuleEnabled).mockResolvedValue(true);
  wireMedicationFindFirst();
  vi.mocked(prisma.medication.update).mockResolvedValue({} as never);
  vi.mocked(prisma.medicationIntakeEvent.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.medicationIntakeEvent.create).mockResolvedValue({} as never);
  vi.mocked(prisma.medicationIntakeEvent.findMany).mockResolvedValue(
    [] as never,
  );
  vi.mocked(prisma.telegramReminderMessage.deleteMany).mockResolvedValue({
    count: 0,
  } as never);
  vi.mocked(prisma.telegramReminderMessage.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.telegramScheduledDeletion.createMany).mockResolvedValue({
    count: 0,
  } as never);
  // Interactive transactions run their callback against the same mocks, on
  // a client that opens no further one (the route writes the intake, its
  // stock and the snooze inside one); batch arrays resolve like Promise.all.
  vi.mocked(prisma.$transaction).mockImplementation(((arg: unknown) =>
    typeof arg === "function"
      ? (arg as (tx: unknown) => unknown)({
          ...prisma,
          $transaction: undefined,
        })
      : Promise.all(arg as Promise<unknown>[])) as never);
  vi.mocked(answerTelegramCallbackQuery).mockResolvedValue(undefined as never);
  vi.mocked(deleteMessage).mockResolvedValue(undefined as never);
  vi.mocked(sendTelegramMessage).mockResolvedValue({
    messageId: 999,
    ok: true,
  } as never);
  // v1.19.0 interactive mood + measurement defaults.
  vi.mocked(logTelegramMood).mockResolvedValue({
    created: true,
    moodEntryId: "mood-1",
    score: 4,
  } as never);
  vi.mocked(attachTelegramMoodNote).mockResolvedValue(true as never);
  vi.mocked(scheduleTelegramAutoDelete).mockResolvedValue(undefined as never);
  vi.mocked(satisfyReminder).mockResolvedValue({ satisfied: true } as never);
  vi.mocked(prisma.telegramPromptContext.create).mockResolvedValue({} as never);
  vi.mocked(prisma.telegramPromptContext.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.telegramPromptContext.delete).mockResolvedValue({} as never);
  vi.mocked(prisma.measurementReminder.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.measurementReminder.update).mockResolvedValue({} as never);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  if (ORIGINAL_SECRET === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET;
  else process.env.TELEGRAM_WEBHOOK_SECRET = ORIGINAL_SECRET;
});

function tgRequest(
  body: unknown,
  headers: Record<string, string> = {
    "x-telegram-bot-api-secret-token": "sekret",
  },
): NextRequest {
  return new NextRequest("http://localhost/api/telegram/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function callbackUpdate(data: string, overrides: Record<string, unknown> = {}) {
  return {
    update_id: 100,
    callback_query: {
      id: "cb-1",
      data,
      from: { id: 7777 },
      message: {
        message_id: 555,
        chat: { id: 7777 },
      },
      ...overrides,
    },
  };
}

describe("Telegram webhook — secret verification", () => {
  it("returns 401 when the X-Telegram-Bot-Api-Secret-Token header is missing", async () => {
    const res = await POST(tgRequest(callbackUpdate("taken:med-1"), {}));
    expect(res.status).toBe(401);
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
  });

  it("returns 401 when the header is present but does not match the env secret", async () => {
    const res = await POST(
      tgRequest(callbackUpdate("taken:med-1"), {
        "x-telegram-bot-api-secret-token": "WRONG",
      }),
    );
    expect(res.status).toBe(401);
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
  });

  it("without TELEGRAM_WEBHOOK_SECRET answers the instance's own secret, and nothing else", async () => {
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    vi.stubEnv("API_TOKEN_HMAC_KEY", "k".repeat(64));
    const send = (token: string) =>
      POST(
        tgRequest(callbackUpdate("taken:med-1"), {
          "x-telegram-bot-api-secret-token": token,
        }),
      );
    expect((await send("undefined")).status).toBe(401);
    expect((await send(telegramWebhookSecret()!)).status).toBe(200);
    expect(answerTelegramCallbackQuery).toHaveBeenCalledTimes(1);
  });

  it("refuses every update while the instance key is the example file's text", async () => {
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    const { createHmac } = await import("node:crypto");
    const example = "<generate with: openssl rand -hex 32>";
    vi.stubEnv("API_TOKEN_HMAC_KEY", example);
    for (const token of [
      "null",
      createHmac("sha256", example)
        .update("healthlog:telegram-webhook:v1")
        .digest("hex"),
    ]) {
      const res = await POST(
        tgRequest(callbackUpdate("taken:med-1"), {
          "x-telegram-bot-api-secret-token": token,
        }),
      );
      expect(res.status).toBe(401);
    }
    expect(answerTelegramCallbackQuery).not.toHaveBeenCalled();
  });

  it("answers a tap from a chat no account is linked to in the response itself", async () => {
    vi.mocked(prisma.user.findFirst).mockResolvedValue(null);
    const res = await POST(tgRequest(callbackUpdate("taken:med-1")));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      method: "answerCallbackQuery",
      callback_query_id: "cb-1",
      text: expect.stringMatching(/\S/),
    });
  });

  // The bots of one server share a secret, so an update of another person's
  // bot passes it. A button that bot sent names an action its text need not.
  it.each([
    ["the account's own bot", "123456", 1],
    ["another bot of this server", "654321", 0],
  ])("a tap on a button of %s", async (_, sender, recorded) => {
    vi.mocked(decrypt).mockReturnValue("123456:abc");
    const message = {
      message_id: 555,
      chat: { id: 7777 },
      from: { id: sender },
    };
    const update = callbackUpdate("mood:5", { message });

    const res = await POST(tgRequest(update));

    expect(res.status).toBe(200);
    expect(logTelegramMood).toHaveBeenCalledTimes(recorded);
    expect(await res.json()).toMatchObject(
      recorded ? { status: "ok" } : { method: "answerCallbackQuery" },
    );
  });

  it("returns 200 with a valid header secret (happy path baseline)", async () => {
    const res = await POST(tgRequest(callbackUpdate("taken:med-1")));
    expect(res.status).toBe(200);
  });
});

describe("Telegram webhook — rate limit", () => {
  it("returns 429 when rate-limited and never reads the secret/user", async () => {
    vi.mocked(checkRateLimit).mockResolvedValueOnce({
      allowed: false,
      remaining: 0,
      resetAt: Date.now() + 60_000,
    } as never);
    const res = await POST(tgRequest(callbackUpdate("taken:med-1")));
    expect(res.status).toBe(429);
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
  });
});

describe("Telegram webhook — callback dispatch", () => {
  it("rejects a callback tied to a managed Guardian reminder without mutating the record", async () => {
    vi.mocked(prisma.telegramReminderMessage.findFirst).mockResolvedValueOnce({
      medication: { userId: "managed-record" },
    } as never);

    const res = await POST(tgRequest(callbackUpdate("taken:med-1")));

    expect(res.status).toBe(200);
    expect(prisma.medication.findFirst).not.toHaveBeenCalled();
    expect(prisma.medication.findMany).not.toHaveBeenCalled();
    expect(prisma.medicationIntakeEvent.create).not.toHaveBeenCalled();
    expect(prisma.medication.update).not.toHaveBeenCalled();
    expect(deleteMessage).not.toHaveBeenCalled();
    expect(answerTelegramCallbackQuery).toHaveBeenCalledWith(
      "decrypted:ENC(token-blob)",
      "cb-1",
      "Invalid action.",
    );
  });

  it("'taken:<medId>' creates a MedicationIntakeEvent + clears snoozedUntil + acks the callback", async () => {
    const res = await POST(tgRequest(callbackUpdate("taken:med-1")));
    expect(res.status).toBe(200);

    expect(prisma.telegramReminderMessage.deleteMany).toHaveBeenCalledWith({
      where: {
        recipientUserId: "user-1",
        medicationId: "med-1",
        medication: { userId: "user-1" },
      },
    });

    // No schedules wired → the take is ad-hoc and inserts standalone.
    expect(prisma.medicationIntakeEvent.create).toHaveBeenCalledTimes(1);
    const intakeArgs = vi.mocked(prisma.medicationIntakeEvent.create).mock
      .calls[0][0];
    expect(intakeArgs.data).toMatchObject({
      userId: "user-1",
      medicationId: "med-1",
      skipped: false,
      source: "REMINDER",
    });
    expect(intakeArgs.data.idempotencyKey).toMatch(
      /^telegram:cb:7777:555:med-1/,
    );

    expect(prisma.medication.update).toHaveBeenCalledWith({
      where: { id: "med-1" },
      data: { snoozedUntil: null },
    });
    // Intake write + snooze reset commit atomically.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // v1.16.10 — the confirmed take consumes inventory units (in the
    // intake transaction, on the created row).
    const { consumeForIntake } =
      await import("@/lib/medications/inventory/consumption");
    expect(consumeForIntake).toHaveBeenCalledTimes(1);
    expect(consumeForIntake).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", medicationId: "med-1" }),
    );

    expect(answerTelegramCallbackQuery).toHaveBeenCalledTimes(1);
    expect(deleteMessage).toHaveBeenCalledWith(
      "decrypted:ENC(token-blob)",
      "7777",
      555,
    );
  });

  it("'taken:<medId>' is idempotent — replaying the same callback with the same message_id does NOT create a second intake event", async () => {
    // First call: existing-row lookup misses → write happens.
    await POST(tgRequest(callbackUpdate("taken:med-1")));
    expect(prisma.medicationIntakeEvent.create).toHaveBeenCalledTimes(1);

    // Second call: existing-row lookup hits → no second write.
    vi.mocked(prisma.medicationIntakeEvent.findUnique).mockResolvedValueOnce({
      id: "intake-existing",
      scheduledFor: new Date("2026-01-05T07:00:00.000Z"),
      takenAt: new Date("2026-01-05T07:02:00.000Z"),
      skipped: false,
      autoRecorded: false,
      deletedAt: null,
    } as never);
    const res2 = await POST(tgRequest(callbackUpdate("taken:med-1")));
    expect(res2.status).toBe(200);
    expect(prisma.medicationIntakeEvent.create).toHaveBeenCalledTimes(1); // unchanged
    // The time of the recorded take, on the person's own clock.
    expect(vi.mocked(answerTelegramCallbackQuery).mock.lastCall?.[2]).toMatch(
      /^Ramipril is already recorded as taken, .+, 08:02\sAM/,
    );
  });

  it("'snooze:<medId>:60' updates the medication's snoozedUntil and answers with the locale-translated message", async () => {
    const res = await POST(tgRequest(callbackUpdate("snooze:med-1:60")));
    expect(res.status).toBe(200);

    expect(prisma.medication.update).toHaveBeenCalledTimes(1);
    const updateArgs = vi.mocked(prisma.medication.update).mock.calls[0][0];
    expect(updateArgs.where).toEqual({ id: "med-1" });
    const snoozedUntil = (updateArgs.data as { snoozedUntil: Date })
      .snoozedUntil;
    expect(snoozedUntil).toBeInstanceOf(Date);
    // Allow some clock drift but verify ~60 minutes ahead.
    const deltaMs = snoozedUntil.getTime() - Date.now();
    expect(deltaMs).toBeGreaterThan(55 * 60_000);
    expect(deltaMs).toBeLessThan(65 * 60_000);

    expect(answerTelegramCallbackQuery).toHaveBeenCalledTimes(1);
    const ackText = vi.mocked(answerTelegramCallbackQuery).mock.calls[0][2];
    expect(ackText).toMatch(/Ramipril/);
    // The answer names the minutes the button carried (an older 1 h button
    // keeps working), in the same "N min" form the new button uses.
    expect(ackText).toMatch(/60\u00a0min/);
  });

  it("'snooze:<medId>:<minutes>' holds the minutes to the setting's range", async () => {
    await POST(tgRequest(callbackUpdate("snooze:med-1:100000")));
    const updateArgs = vi.mocked(prisma.medication.update).mock.calls[0][0];
    const deltaMs =
      (updateArgs.data as { snoozedUntil: Date }).snoozedUntil.getTime() -
      Date.now();
    expect(deltaMs).toBeLessThanOrEqual(240 * 60_000 + 1000);
  });

  it("'skip:<medId>' creates an intake event with skipped=true and snoozes through the person's own end of day", async () => {
    // 23:30 UTC is already 01:30 the next day in Berlin: the snooze ends at
    // Berlin's next midnight, not at the end of the UTC day half an hour on.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-10T23:30:00.000Z"));
    const res = await POST(tgRequest(callbackUpdate("skip:med-1")));
    expect(res.status).toBe(200);

    expect(prisma.medicationIntakeEvent.create).toHaveBeenCalledTimes(1);
    const intakeArgs = vi.mocked(prisma.medicationIntakeEvent.create).mock
      .calls[0][0];
    expect(intakeArgs.data).toMatchObject({
      userId: "user-1",
      medicationId: "med-1",
      skipped: true,
      takenAt: null,
      source: "REMINDER",
    });
    expect(intakeArgs.data.idempotencyKey).toMatch(
      /^telegram:skip:7777:555:med-1/,
    );

    const updateArgs = vi.mocked(prisma.medication.update).mock.calls[0][0];
    const snoozedUntil = (updateArgs.data as { snoozedUntil: Date })
      .snoozedUntil;
    expect(snoozedUntil.toISOString()).toBe("2026-06-11T21:59:59.999Z");
    // Skip row + rest-of-day snooze commit atomically.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // A new row on no slot holds no stock to give back.
    const { consumeForIntake, restoreForIntake } =
      await import("@/lib/medications/inventory/consumption");
    expect(consumeForIntake).not.toHaveBeenCalled();
    expect(restoreForIntake).not.toHaveBeenCalled();
  });

  it("'ack:<medId>' answers the callback without creating an intake event", async () => {
    const res = await POST(tgRequest(callbackUpdate("ack:med-1")));
    expect(res.status).toBe(200);

    expect(prisma.medicationIntakeEvent.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(answerTelegramCallbackQuery).toHaveBeenCalledTimes(1);
    expect(deleteMessage).toHaveBeenCalledTimes(1);
  });

  it("unknown callback action is acked with an 'unknown action' message and writes nothing", async () => {
    const res = await POST(tgRequest(callbackUpdate("totally:bogus")));
    expect(res.status).toBe(200);

    expect(prisma.medicationIntakeEvent.create).not.toHaveBeenCalled();
    expect(prisma.medication.update).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(answerTelegramCallbackQuery).toHaveBeenCalledTimes(1);
    const ackText = vi.mocked(answerTelegramCallbackQuery).mock.calls[0][2];
    expect(ackText).toMatch(/unknown action/i);
  });

  it("ignores callbacks from chats with no enrolled Telegram user (no answer, no DB writes)", async () => {
    vi.mocked(prisma.user.findFirst).mockResolvedValueOnce(null);
    const res = await POST(tgRequest(callbackUpdate("taken:med-1")));
    expect(res.status).toBe(200);
    expect(answerTelegramCallbackQuery).not.toHaveBeenCalled();
    expect(prisma.medicationIntakeEvent.create).not.toHaveBeenCalled();
  });

  it("rejects 'taken' for an inactive medication and acks with the localised error", async () => {
    vi.mocked(prisma.medication.findMany).mockResolvedValueOnce([]);
    const res = await POST(tgRequest(callbackUpdate("taken:med-1")));
    expect(res.status).toBe(200);

    expect(prisma.medicationIntakeEvent.create).not.toHaveBeenCalled();
    const ackText = vi.mocked(answerTelegramCallbackQuery).mock.calls[0][2];
    expect(ackText).toMatch(/medication.*not.*found.*inactive/i);
  });

  it("'snooze' with an empty medication id acks with errorInvalidAction (no writes)", async () => {
    const res = await POST(tgRequest(callbackUpdate("snooze::60")));
    expect(res.status).toBe(200);
    expect(prisma.medication.update).not.toHaveBeenCalled();
    const ackText = vi.mocked(answerTelegramCallbackQuery).mock.calls[0][2];
    expect(ackText).toMatch(/invalid action/i);
  });

  it("'snooze' for a missing medication acks with medicationNotFound (no update)", async () => {
    vi.mocked(prisma.medication.findMany).mockResolvedValueOnce([]);
    const res = await POST(tgRequest(callbackUpdate("snooze:med-X:60")));
    expect(res.status).toBe(200);
    expect(prisma.medication.update).not.toHaveBeenCalled();
    const ackText = vi.mocked(answerTelegramCallbackQuery).mock.calls[0][2];
    expect(ackText).toMatch(/medication not found/i);
  });

  it("'add:<medId>:umid:<userMsgId>' creates an intake event and deletes both bot + user messages", async () => {
    const res = await POST(tgRequest(callbackUpdate("add:med-1:umid:1234")));
    expect(res.status).toBe(200);

    expect(prisma.medicationIntakeEvent.create).toHaveBeenCalledTimes(1);
    const intakeArgs = vi.mocked(prisma.medicationIntakeEvent.create).mock
      .calls[0][0];
    expect(intakeArgs.data.idempotencyKey).toMatch(
      /^telegram:add:7777:555:med-1/,
    );

    // Bot's selection message + user's /add command message both deleted.
    const deleteCalls = vi.mocked(deleteMessage).mock.calls;
    const ids = deleteCalls.map((c) => c[2]);
    expect(ids).toContain(555);
    expect(ids).toContain(1234);
  });

  it("'cancel_add:umid:1234' deletes both messages and acks with the cancelled message", async () => {
    const res = await POST(tgRequest(callbackUpdate("cancel_add:umid:1234")));
    expect(res.status).toBe(200);

    expect(prisma.medicationIntakeEvent.create).not.toHaveBeenCalled();
    const ids = vi.mocked(deleteMessage).mock.calls.map((c) => c[2]);
    expect(ids).toContain(555);
    expect(ids).toContain(1234);
    const ackText = vi.mocked(answerTelegramCallbackQuery).mock.calls[0][2];
    expect(ackText).toMatch(/canceled/i);
  });
});

describe("Telegram webhook — text-message dispatch", () => {
  it("returns 200 'ok' for /help and replies with help text", async () => {
    const update = {
      update_id: 200,
      message: {
        message_id: 11,
        text: "/help",
        chat: { id: 7777 },
      },
    };
    const res = await POST(tgRequest(update));
    expect(res.status).toBe(200);
    expect(sendTelegramMessage).toHaveBeenCalledTimes(1);
    const text = vi.mocked(sendTelegramMessage).mock.calls[0][2];
    expect(text).toMatch(/available commands/i);
  });

  it("ignores unrelated text — never calls sendTelegramMessage", async () => {
    const update = {
      update_id: 201,
      message: {
        message_id: 12,
        text: "the weather is nice today",
        chat: { id: 7777 },
      },
    };
    const res = await POST(tgRequest(update));
    expect(res.status).toBe(200);
    expect(sendTelegramMessage).not.toHaveBeenCalled();
    expect(prisma.medicationIntakeEvent.create).not.toHaveBeenCalled();
  });

  /**
   * The bare word is an alias for `/help`. It knew "help" and "hilfe", so the
   * four other shipped languages asking for help fell through to the intake
   * keyword, failed it, and the handler returned without sending anything —
   * silence, not an error. These pin one spelling per shipped language.
   */
  it.each([
    ["help", 210],
    ["Hilfe", 211],
    ["aide", 212],
    ["ayuda", 213],
    ["aiuto", 214],
    ["Pomoc", 215],
    ["hulp", 217],
    ["도움말", 218],
    ["Ajuda", 219],
  ])("answers the bare help word %s", async (word, updateId) => {
    const res = await POST(
      tgRequest({
        update_id: updateId,
        message: { message_id: 20, text: word, chat: { id: 7777 } },
      }),
    );
    expect(res.status).toBe(200);
    expect(sendTelegramMessage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendTelegramMessage).mock.calls[0][2]).toMatch(
      /available commands/i,
    );
  });

  it("does not swallow a sentence that merely starts with a help word", async () => {
    // The alias matches the WHOLE message; "help me log my weight" is prose
    // the later paths should still see, not a command.
    const res = await POST(
      tgRequest({
        update_id: 216,
        message: {
          message_id: 21,
          text: "help me log my weight",
          chat: { id: 7777 },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(sendTelegramMessage).not.toHaveBeenCalled();
  });

  it.each([
    ["bonjour", 220],
    ["Hola", 221],
    ["ciao", 222],
    ["cześć", 223],
    ["Hoi", 224],
    ["안녕하세요", 225],
    ["Olá", 226],
  ])("answers the greeting %s", async (word, updateId) => {
    const res = await POST(
      tgRequest({
        update_id: updateId,
        message: { message_id: 22, text: word, chat: { id: 7777 } },
      }),
    );
    expect(res.status).toBe(200);
    expect(sendTelegramMessage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendTelegramMessage).mock.calls[0][2]).toMatch(/👋/);
  });

  it("greeting like 'hi' echoes a friendly reply", async () => {
    const res = await POST(
      tgRequest({
        update_id: 202,
        message: {
          message_id: 13,
          text: "hi",
          chat: { id: 7777 },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(sendTelegramMessage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendTelegramMessage).mock.calls[0][2]).toMatch(/Hi!/);
  });

  it("/add with no active medications replies with the 'no active' message", async () => {
    vi.mocked(prisma.medication.findMany).mockResolvedValueOnce([]);
    const res = await POST(
      tgRequest({
        update_id: 203,
        message: {
          message_id: 14,
          text: "/add",
          chat: { id: 7777 },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(prisma.medicationIntakeEvent.create).not.toHaveBeenCalled();
    expect(vi.mocked(sendTelegramMessage).mock.calls[0][2]).toMatch(
      /no active medication/i,
    );
  });

  it("/add with exactly one active medication marks it taken without prompting", async () => {
    vi.mocked(prisma.medication.findMany).mockResolvedValueOnce([
      { active: true, id: "med-only", name: "Aspirin", dose: "100mg" },
    ] as never);
    const res = await POST(
      tgRequest({
        update_id: 204,
        message: {
          message_id: 15,
          text: "/add",
          chat: { id: 7777 },
        },
      }),
    );
    expect(res.status).toBe(200);
    // The list, then markMedicationTaken's lookup of the one it found.
    expect(prisma.medication.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.medicationIntakeEvent.create).toHaveBeenCalledTimes(1);
  });

  it("/add with multiple medications sends a keyboard listing them with cancel_add", async () => {
    // Read twice: once for the list, once with the plans for the amounts.
    const listed = [
      { id: "med-a", name: "Aspirin", dose: "100mg" },
      { id: "med-b", name: "Bisoprolol", dose: "5mg" },
    ].map((m) => ({
      ...m,
      active: true,
      unitsPerDose: 1,
      schedules: [],
    })) as never;
    vi.mocked(prisma.medication.findMany)
      .mockResolvedValueOnce(listed)
      .mockResolvedValueOnce(listed);

    const res = await POST(
      tgRequest({
        update_id: 205,
        message: {
          message_id: 16,
          text: "/add",
          chat: { id: 7777 },
        },
      }),
    );
    expect(res.status).toBe(200);

    expect(sendTelegramMessage).toHaveBeenCalledTimes(1);
    const opts = vi.mocked(sendTelegramMessage).mock.calls[0][3] as {
      replyMarkup: {
        inline_keyboard: { text: string; callback_data: string }[][];
      };
    };
    const flatData = opts.replyMarkup.inline_keyboard
      .flat()
      .map((b) => b.callback_data);
    expect(flatData).toEqual(
      expect.arrayContaining([
        "add:med-a:umid:16",
        "add:med-b:umid:16",
        "cancel_add:umid:16",
      ]),
    );
    expect(opts.replyMarkup.inline_keyboard[0][0].text).toMatch(
      /^Aspirin \(100\s?mg\)$/,
    );
    // No intake yet — user still has to choose.
    expect(prisma.medicationIntakeEvent.create).not.toHaveBeenCalled();
  });

  it("'taken Ramipril' (text command) creates an intake event for the matched medication", async () => {
    const res = await POST(
      tgRequest({
        update_id: 206,
        message: {
          message_id: 17,
          text: "taken Ramipril",
          chat: { id: 7777 },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(prisma.medicationIntakeEvent.create).toHaveBeenCalledTimes(1);
    const intakeArgs = vi.mocked(prisma.medicationIntakeEvent.create).mock
      .calls[0][0];
    expect(intakeArgs.data.idempotencyKey).toMatch(/^telegram:text:206:med-1/);
  });

  it("'taken' (no name) with no clearly matching medication asks for a medication name", async () => {
    // findMany returns 2 → ambiguous → ask
    vi.mocked(prisma.medication.findMany).mockResolvedValueOnce([
      { active: true, id: "med-a", name: "Aspirin" },
      { active: true, id: "med-b", name: "Bisoprolol" },
    ] as never);
    const res = await POST(
      tgRequest({
        update_id: 207,
        message: {
          message_id: 18,
          text: "taken",
          chat: { id: 7777 },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(prisma.medicationIntakeEvent.create).not.toHaveBeenCalled();
    expect(vi.mocked(sendTelegramMessage).mock.calls[0][2]).toMatch(
      /specify a medication/i,
    );
  });

  it("'taken UnknownMed' replies with the medication-not-found message and writes nothing", async () => {
    // The lookup by name finds nothing.
    vi.mocked(prisma.medication.findMany).mockResolvedValueOnce([]);

    const res = await POST(
      tgRequest({
        update_id: 208,
        message: {
          message_id: 19,
          text: "taken UnknownMed",
          chat: { id: 7777 },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(prisma.medicationIntakeEvent.create).not.toHaveBeenCalled();
    expect(vi.mocked(sendTelegramMessage).mock.calls[0][2]).toMatch(
      /not found/i,
    );
  });

  it("returns 200 ignored when the body has no message and no callback_query", async () => {
    const res = await POST(
      tgRequest({
        update_id: 999,
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe("ignored");
  });

  it("returns 200 ignored when the body has no update_id", async () => {
    const res = await POST(tgRequest({ message: { text: "/help" } }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe("ignored");
  });

  it("returns 200 'invalid json' when the request body is malformed JSON", async () => {
    const req = new NextRequest("http://localhost/api/telegram/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-telegram-bot-api-secret-token": "sekret",
      },
      body: "{not-valid",
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe("invalid json");
  });
});

describe("Telegram webhook — slot convergence (v1.16.9)", () => {
  // Daily 09:00 Berlin med; the worker pre-minted the pending REMINDER row
  // at the canonical slot instant. A Telegram take/skip must converge onto
  // that row instead of inserting a second row anchored at `now` — the old
  // shape left the pending row open to auto-miss, punishing compliance for
  // a dose the user explicitly confirmed.
  const SLOT_0900_BERLIN = new Date("2026-06-10T07:00:00.000Z"); // 09:00 CEST
  const NOW_0903_BERLIN = new Date("2026-06-10T07:03:00.000Z"); // 09:03 CEST

  const scheduleRow = {
    id: "sched-1",
    windowStart: "09:00",
    windowEnd: "09:00",
    daysOfWeek: null,
    timesOfDay: ["09:00"],
    reminderGraceMinutes: null,
    rrule: "FREQ=DAILY",
    rollingIntervalDays: null,
    scheduleType: "SCHEDULED",
    cyclicOnWeeks: null,
    cyclicOffWeeks: null,
    doseWindows: null,
  };

  const pendingReminderRow = {
    id: "evt-pending-0900",
    takenAt: null,
    skipped: false,
    idempotencyKey: null,
    scheduledFor: SLOT_0900_BERLIN,
    source: "REMINDER",
    createdAt: new Date("2026-06-10T05:00:00.000Z"),
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_0903_BERLIN);
    wireMedicationFindFirst([scheduleRow]);
    vi.mocked(prisma.medicationIntakeEvent.findMany).mockResolvedValue([
      pendingReminderRow,
    ] as never);
    vi.mocked(prisma.medicationIntakeEvent.update).mockImplementation(((args: {
      data: Record<string, unknown>;
    }) =>
      Promise.resolve({
        ...pendingReminderRow,
        ...args.data,
        syncVersion: 2,
      })) as never);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("a take converges onto the pending REMINDER row via the reminder's own slot", async () => {
    vi.mocked(prisma.telegramReminderMessage.findFirst).mockResolvedValue({
      date: "2026-06-10",
      timeOfDay: "09:00",
    } as never);

    const res = await POST(tgRequest(callbackUpdate("taken:med-1")));
    expect(res.status).toBe(200);

    expect(prisma.telegramReminderMessage.findFirst).toHaveBeenCalledWith({
      where: {
        recipientUserId: "user-1",
        medicationId: "med-1",
        chatId: "7777",
        messageId: 555,
      },
      select: { date: true, timeOfDay: true },
    });

    // The pending row was updated in place — never a duplicate insert.
    expect(prisma.medicationIntakeEvent.create).not.toHaveBeenCalled();
    expect(prisma.medicationIntakeEvent.update).toHaveBeenCalledTimes(1);
    const update = vi.mocked(prisma.medicationIntakeEvent.update).mock
      .calls[0][0] as {
      where: { id: string };
      data: { takenAt: Date; skipped: boolean; autoMissed?: boolean };
    };
    expect(update.where.id).toBe("evt-pending-0900");
    expect(update.data.takenAt?.getTime()).toBe(NOW_0903_BERLIN.getTime());
    expect(update.data.skipped).toBe(false);
    expect(update.data.autoMissed).toBe(false);
    expect(invalidateUserMedications).toHaveBeenCalledWith("user-1");
  });

  it("books the reminder's own dose on the last day of a course after it ended", async () => {
    // The course ran through 9 June; yesterday's 09:00 reminder is confirmed
    // the next morning. The dose belongs to a day the course covered.
    wireMedicationFindFirst([scheduleRow], [], {
      ...MEDICATION,
      dose: "5\u00a0mg",
      startsOn: null,
      endsOn: new Date("2026-06-09T00:00:00.000Z"),
      endedAt: null,
    });
    vi.mocked(prisma.telegramReminderMessage.findFirst).mockResolvedValue({
      date: "2026-06-09",
      timeOfDay: "09:00",
    } as never);

    await POST(tgRequest(callbackUpdate("taken:med-1")));

    expect(prisma.$transaction).toHaveBeenCalled();
    expect(vi.mocked(answerTelegramCallbackQuery).mock.calls[0][2]).not.toMatch(
      /not found or inactive/i,
    );
  });

  it("a take converges via band attribution when no reminder row matches", async () => {
    vi.mocked(prisma.telegramReminderMessage.findFirst).mockResolvedValue(null);
    const res = await POST(tgRequest(callbackUpdate("taken:med-1")));
    expect(res.status).toBe(200);
    // 09:03 sits inside the 09:00 band → same convergence, no second row.
    expect(prisma.medicationIntakeEvent.create).not.toHaveBeenCalled();
    expect(prisma.medicationIntakeEvent.update).toHaveBeenCalledTimes(1);
    expect(
      (
        vi.mocked(prisma.medicationIntakeEvent.update).mock.calls[0][0] as {
          where: { id: string };
        }
      ).where.id,
    ).toBe("evt-pending-0900");
  });

  it("a skip converges onto the pending REMINDER row as skipped (no orphan + no miss)", async () => {
    vi.mocked(prisma.telegramReminderMessage.findFirst).mockResolvedValue({
      date: "2026-06-10",
      timeOfDay: "09:00",
    } as never);

    const res = await POST(tgRequest(callbackUpdate("skip:med-1")));
    expect(res.status).toBe(200);

    expect(prisma.medicationIntakeEvent.create).not.toHaveBeenCalled();
    expect(prisma.medicationIntakeEvent.update).toHaveBeenCalledTimes(1);
    const update = vi.mocked(prisma.medicationIntakeEvent.update).mock
      .calls[0][0] as {
      where: { id: string };
      data: { takenAt: Date | null; skipped: boolean };
    };
    expect(update.where.id).toBe("evt-pending-0900");
    expect(update.data.takenAt).toBeNull();
    expect(update.data.skipped).toBe(true);
    expect(invalidateUserMedications).toHaveBeenCalledWith("user-1");
  });

  it("an exotic-zone reminder slot reconstructs on the correct local day", async () => {
    // Pacific/Kiritimati (UTC+14): 09:00 on 2026-06-10 local is
    // 2026-06-09T19:00Z — a naive UTC-noon reference would land a day off.
    const slotKiritimati = new Date("2026-06-09T19:00:00.000Z");
    const nowKiritimati = new Date("2026-06-09T19:05:00.000Z");
    vi.setSystemTime(nowKiritimati);
    vi.mocked(prisma.user.findFirst).mockResolvedValue({
      ...TG_USER,
      timezone: "Pacific/Kiritimati",
    } as never);
    const pendingRow = {
      ...pendingReminderRow,
      scheduledFor: slotKiritimati,
    };
    vi.mocked(prisma.medicationIntakeEvent.findMany).mockResolvedValue([
      pendingRow,
    ] as never);
    vi.mocked(prisma.telegramReminderMessage.findFirst).mockResolvedValue({
      date: "2026-06-10",
      timeOfDay: "09:00",
    } as never);

    const res = await POST(tgRequest(callbackUpdate("taken:med-1")));
    expect(res.status).toBe(200);
    expect(prisma.medicationIntakeEvent.create).not.toHaveBeenCalled();
    expect(prisma.medicationIntakeEvent.update).toHaveBeenCalledTimes(1);
    const update = vi.mocked(prisma.medicationIntakeEvent.update).mock
      .calls[0][0] as { where: { id: string } };
    expect(update.where.id).toBe("evt-pending-0900");
  });
});

describe("Telegram webhook — GET verification", () => {
  it("returns 200 with a valid header secret", async () => {
    const req = new NextRequest("http://localhost/api/telegram/webhook", {
      headers: { "x-telegram-bot-api-secret-token": "sekret" },
    });
    const res = await GET(req);
    expect(res.status).toBe(200);
  });

  it("returns 401 without a header secret", async () => {
    const req = new NextRequest("http://localhost/api/telegram/webhook");
    const res = await GET(req);
    expect(res.status).toBe(401);
  });
});

describe("Telegram webhook — interactive mood (v1.19.0)", () => {
  it("logs a MoodEntry on a 1–5 tap, scoped to the linked chat's user", async () => {
    const res = await POST(tgRequest(callbackUpdate("mood:4")));
    expect(res.status).toBe(200);
    expect(logTelegramMood).toHaveBeenCalledTimes(1);
    const arg = vi.mocked(logTelegramMood).mock.calls[0][0];
    // userId resolved from the linked chat (TG_USER), never the payload.
    expect(arg.userId).toBe("user-1");
    expect(arg.score).toBe(4);
    // Stable per-tap idempotency id keyed on chat + message + score.
    expect(arg.externalId).toContain("telegram:mood:7777:555:4");
    // Calm callback toast, prompt deleted (no chat echo of the score).
    expect(answerTelegramCallbackQuery).toHaveBeenCalled();
    expect(deleteMessage).toHaveBeenCalledWith(
      "decrypted:ENC(token-blob)",
      "7777",
      555,
    );
  });

  it("writes nothing on a tap when Mood was switched off since the prompt", async () => {
    vi.mocked(isModuleEnabled).mockResolvedValueOnce(false);
    const res = await POST(tgRequest(callbackUpdate("mood:4")));
    expect(res.status).toBe(200);
    expect(isModuleEnabled).toHaveBeenCalledWith("user-1", "mood");
    expect(logTelegramMood).not.toHaveBeenCalled();
    expect(answerTelegramCallbackQuery).toHaveBeenCalledTimes(1);
  });

  it("rejects an out-of-range mood score without writing", async () => {
    const res = await POST(tgRequest(callbackUpdate("mood:9")));
    expect(res.status).toBe(200);
    expect(logTelegramMood).not.toHaveBeenCalled();
  });

  it("rejects a mood tap from an unlinked / foreign chat", async () => {
    vi.mocked(prisma.user.findFirst).mockResolvedValueOnce(null);
    const res = await POST(
      tgRequest(
        callbackUpdate("mood:5", {
          from: { id: 4242 },
          message: { message_id: 1, chat: { id: 4242 } },
        }),
      ),
    );
    expect(res.status).toBe(200);
    expect(logTelegramMood).not.toHaveBeenCalled();
    expect(answerTelegramCallbackQuery).not.toHaveBeenCalled();
  });

  it("offers a force_reply note prompt and records its prompt context", async () => {
    vi.mocked(sendTelegramMessage).mockResolvedValueOnce({
      messageId: 4321,
      ok: true,
    } as never);
    await POST(tgRequest(callbackUpdate("mood:3")));
    const sendArgs = vi.mocked(sendTelegramMessage).mock.calls[0];
    // force_reply markup opens the user's reply box pre-targeted at the bot.
    expect(sendArgs[3]).toMatchObject({
      replyMarkup: { force_reply: true },
    });
    expect(prisma.telegramPromptContext.create).toHaveBeenCalledTimes(1);
    const ctx = vi.mocked(prisma.telegramPromptContext.create).mock.calls[0][0];
    expect(ctx.data).toMatchObject({
      userId: "user-1",
      chatId: "7777",
      promptMsgId: 4321,
      kind: "mood_note",
      refId: "mood-1",
    });
    // The note prompt is scheduled to self-clean (~30 min).
    expect(scheduleTelegramAutoDelete).toHaveBeenCalledWith(
      "user-1",
      "7777",
      [4321],
    );
  });

  it("attaches a free-text reply to the just-logged mood entry", async () => {
    vi.mocked(prisma.telegramPromptContext.findUnique).mockResolvedValueOnce({
      id: "ctx-1",
      userId: "user-1",
      kind: "mood_note",
      refId: "mood-1",
      expiresAt: new Date(Date.now() + 60_000),
    } as never);
    const res = await POST(
      tgRequest({
        update_id: 900,
        message: {
          message_id: 60,
          text: "Slept badly",
          chat: { id: 7777 },
          reply_to_message: { message_id: 4321 },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(attachTelegramMoodNote).toHaveBeenCalledWith({
      userId: "user-1",
      moodEntryId: "mood-1",
      note: "Slept badly",
    });
    // The prompt context row is consumed so a reply can't be replayed.
    expect(prisma.telegramPromptContext.delete).toHaveBeenCalledWith({
      where: { id: "ctx-1" },
    });
    // Note, prompt, and confirmation are scheduled to self-clean.
    expect(scheduleTelegramAutoDelete).toHaveBeenCalled();
  });

  it("does not attach a note when the reply context belongs to another user", async () => {
    vi.mocked(prisma.telegramPromptContext.findUnique).mockResolvedValueOnce({
      id: "ctx-2",
      userId: "someone-else",
      kind: "mood_note",
      refId: "mood-99",
      expiresAt: new Date(Date.now() + 60_000),
    } as never);
    const res = await POST(
      tgRequest({
        update_id: 901,
        message: {
          message_id: 61,
          text: "leak attempt",
          chat: { id: 7777 },
          reply_to_message: { message_id: 4321 },
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(attachTelegramMoodNote).not.toHaveBeenCalled();
  });

  it("mood_later puts the prompt off by the hour it answers with, and deletes it", async () => {
    const res = await POST(tgRequest(callbackUpdate("mood_later:120")));
    expect(res.status).toBe(200);
    const { data } = vi.mocked(prisma.notificationEvent.create).mock
      .calls[0][0];
    const minutes = ((data.createdAt as Date).getTime() - Date.now()) / 60_000;
    expect(Math.round(minutes)).toBe(60);
    expect(deleteMessage).toHaveBeenCalled();
    expect(logTelegramMood).not.toHaveBeenCalled();
  });
});

describe("Telegram webhook — interactive measurement reminder (v1.19.0)", () => {
  it("measure_done satisfies the reminder via the shared primitive", async () => {
    vi.mocked(prisma.measurementReminder.findFirst).mockResolvedValueOnce({
      id: "rem-1",
      intervalDays: 7,
      rrule: null,
      anchorDate: null,
      notifyHour: 9,
      lastSatisfiedAt: null,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    } as never);
    const res = await POST(tgRequest(callbackUpdate("measure_done:rem-1")));
    expect(res.status).toBe(200);
    expect(satisfyReminder).toHaveBeenCalledTimes(1);
    expect(deleteMessage).toHaveBeenCalled();
  });

  it("measure_done on a foreign reminder is a no-op", async () => {
    vi.mocked(prisma.measurementReminder.findFirst).mockResolvedValueOnce(null);
    const res = await POST(tgRequest(callbackUpdate("measure_done:rem-x")));
    expect(res.status).toBe(200);
    expect(satisfyReminder).not.toHaveBeenCalled();
  });

  it("measure_later pushes nextDueAt forward (one-shot snooze)", async () => {
    vi.mocked(prisma.measurementReminder.findFirst).mockResolvedValueOnce({
      id: "rem-2",
    } as never);
    const res = await POST(
      tgRequest(callbackUpdate("measure_later:rem-2:180")),
    );
    expect(res.status).toBe(200);
    expect(prisma.measurementReminder.update).toHaveBeenCalledTimes(1);
    const arg = vi.mocked(prisma.measurementReminder.update).mock.calls[0][0];
    expect(arg.where).toEqual({ id: "rem-2" });
    expect(arg.data.nextDueAt).toBeInstanceOf(Date);
    expect(arg.data.snoozedUntil).toEqual(arg.data.nextDueAt);
    expect(deleteMessage).toHaveBeenCalled();
  });
});

describe("Telegram webhook — GET verification is rate-limited first", () => {
  // The reachability GET compares the same bot secret the POST does and
  // answers 200 against 401. Without the limit in front it is an unthrottled
  // oracle for guessing that secret, so a VALID secret over the limit must
  // still be refused — that ordering is the whole point.
  it("returns 429 for a valid secret when over the limit", async () => {
    vi.mocked(checkRateLimit).mockResolvedValue({
      allowed: false,
      remaining: 0,
      resetAt: Date.now() + 60_000,
    } as never);

    const res = await GET(
      new NextRequest("http://localhost/api/telegram/webhook", {
        headers: { "x-telegram-bot-api-secret-token": "test-secret" },
      }),
    );

    expect(res.status).toBe(429);
    expect(checkRateLimit).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(checkRateLimit).mock.calls[0][0])).toMatch(
      /^telegram-webhook:/,
    );
  });
});

/**
 * #1033 — a medication kept as a record is never offered, recorded or snoozed
 * from Telegram, the same as on the web.
 */
describe("POST /api/telegram/webhook — record-only medications", () => {
  function textUpdate(text: string) {
    return {
      update_id: 300,
      message: { message_id: 30, text, chat: { id: 7777 }, from: { id: 7777 } },
    };
  }

  function whereOf(call: unknown): Record<string, unknown> {
    return (call as [{ where: Record<string, unknown> }])[0].where;
  }

  it("/add lists tracked medications only", async () => {
    await POST(tgRequest(textUpdate("/add")));
    const where = whereOf(vi.mocked(prisma.medication.findMany).mock.calls[0]);
    expect(where).toMatchObject({ active: true, trackIntake: true });
  });

  it("the 'taken' keyword resolves tracked medications only", async () => {
    await POST(tgRequest(textUpdate("taken Ramipril")));
    const where = whereOf(vi.mocked(prisma.medication.findMany).mock.calls[0]);
    expect(where).toMatchObject({ active: true, trackIntake: true });
  });

  it("a reminder button on a record-only medication records nothing", async () => {
    await POST(tgRequest(callbackUpdate("taken:med-1")));
    // The gate lookup: a record-only medication resolves to nothing here,
    // so no dose is written (later lookups only bind an admitted dose).
    const calls = vi.mocked(prisma.medication.findMany).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    expect(whereOf(calls[0])).toMatchObject({
      id: "med-1",
      active: true,
      trackIntake: true,
    });
  });
});

/**
 * With the Medications module switched off the bot offers no dose and books
 * none: the web shows no medication surface and the reminder jobs are
 * silent, so a reminder button left in the chat, the /add list and the
 * "taken" keyword do nothing either.
 */
describe("POST /api/telegram/webhook with the Medications module off", () => {
  function textUpdate(text: string) {
    return {
      update_id: 400,
      message: { message_id: 40, text, chat: { id: 7777 }, from: { id: 7777 } },
    };
  }

  beforeEach(() => {
    vi.mocked(isModuleEnabled).mockResolvedValue(false);
  });

  it.each(["taken:med-1", "skip:med-1", "add:med-1"])(
    "the %s button books nothing",
    async (data) => {
      const res = await POST(tgRequest(callbackUpdate(data)));
      expect(res.status).toBe(200);
      expect(isModuleEnabled).toHaveBeenCalledWith("user-1", "medications");
      expect(prisma.medicationIntakeEvent.create).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it("the snooze button snoozes nothing", async () => {
    await POST(tgRequest(callbackUpdate("snooze:med-1:60")));
    expect(prisma.medication.update).not.toHaveBeenCalled();
    expect(vi.mocked(answerTelegramCallbackQuery).mock.calls[0][2]).toMatch(
      /not found/i,
    );
  });

  it("/add offers nothing", async () => {
    await POST(tgRequest(textUpdate("/add")));
    expect(prisma.medication.findMany).not.toHaveBeenCalled();
    expect(vi.mocked(sendTelegramMessage).mock.calls[0][2]).toMatch(
      /no active medications/i,
    );
  });

  it("the 'taken' keyword records nothing", async () => {
    await POST(tgRequest(textUpdate("taken Ramipril")));
    expect(prisma.medicationIntakeEvent.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

/**
 * A reminder button left in the chat takes no dose for a course that has
 * since ended, which would also take a unit off the stock. The list side is
 * pinned in `src/lib/__tests__/telegram-dose-medications.test.ts`.
 */
describe("POST /api/telegram/webhook on an ended course", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const ENDED = {
    ...MEDICATION,
    dose: "5\u00a0mg",
    startsOn: new Date(Date.now() - 20 * DAY_MS),
    endsOn: new Date(Date.now() - 3 * DAY_MS),
    endedAt: null,
  };
  it("the taken button on an ended course books nothing", async () => {
    wireMedicationFindFirst([], [], ENDED);
    await POST(tgRequest(callbackUpdate("taken:med-1")));
    expect(prisma.medicationIntakeEvent.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(vi.mocked(answerTelegramCallbackQuery).mock.calls[0][2]).toMatch(
      /not found or inactive/i,
    );
  });

  it("the skip button on an ended course books nothing", async () => {
    wireMedicationFindFirst([], [], ENDED);
    await POST(tgRequest(callbackUpdate("skip:med-1")));
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
