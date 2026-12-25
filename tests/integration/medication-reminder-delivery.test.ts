/**
 * What one due dose sends, from the worker's tick to the delivery ledger: the
 * real check, the real dispatcher, the real mail transport against the local
 * responder the end-to-end suite uses.
 *
 * The phone's arm cannot deliver here (no APNs key). What the ledger shows of
 * it is the decision: reached and refused by the transport, or held back
 * because the phone reminds on its own.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { encrypt } from "@/lib/crypto";
import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";

import {
  SMTP_STUB_FROM,
  SMTP_STUB_HOST,
  startSmtpStub,
  type SmtpStub,
} from "../../e2e/setup/smtp-stub";
import { getPrismaClient, truncateAllTables } from "./setup";

const USER_ID = "reminder-delivery-user";
const RECIPIENT = "reminder-delivery@example.test";
/** 08:01 in Berlin, a minute into the dose's window. */
const DUE = new Date("2026-11-17T07:01:00.000Z");

let smtp: SmtpStub;

beforeAll(async () => {
  smtp = await startSmtpStub();
});

afterAll(async () => {
  await smtp.close();
});

beforeEach(async () => {
  vi.stubEnv("SMTP_HOST", SMTP_STUB_HOST);
  vi.stubEnv("SMTP_PORT", String(smtp.port));
  vi.stubEnv("SMTP_FROM", SMTP_STUB_FROM);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(DUE);
  smtp.reset();
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  await prisma.user.create({
    data: {
      id: USER_ID,
      username: "reminder-delivery",
      timezone: "Europe/Berlin",
      locale: "en",
      devices: {
        create: {
          platform: "ios",
          token: "phone",
          bundleId: "test",
          apnsToken: "ab".repeat(32),
          apnsEnvironment: "sandbox",
        },
      },
      notificationChannels: {
        create: [
          { type: "APNS", enabled: true, config: encrypt("{}") },
          {
            type: "EMAIL",
            enabled: true,
            config: encrypt(JSON.stringify({ recipient: RECIPIENT })),
          },
          {
            type: "NTFY",
            enabled: false,
            config: encrypt(
              JSON.stringify({
                serverUrl: "https://ntfy.example.com",
                topic: "off",
              }),
            ),
          },
        ],
      },
      medications: {
        create: {
          name: "Morning tablet",
          dose: "1 tablet",
          notificationsEnabled: true,
          startsOn: new Date("2026-11-01T00:00:00.000Z"),
          createdAt: new Date("2026-11-01T00:00:00.000Z"),
          schedules: {
            create: {
              windowStart: "08:00",
              windowEnd: "09:00",
              timesOfDay: ["08:00"],
              rrule: "FREQ=DAILY",
              scheduleType: "SCHEDULED",
            },
          },
        },
      },
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** One tick, and the ledger rows it wrote: the write follows the answer. */
async function tick() {
  await handleReminderCheck([]);
  const read = () =>
    getPrismaClient().pushAttempt.findMany({
      orderBy: { channel: "asc" },
      select: { channel: true, eventType: true, result: true, reason: true },
    });
  await vi.waitFor(async () => expect((await read()).length).toBe(2), {
    timeout: 10_000,
  });
  return read();
}

const EMAIL = {
  channel: "EMAIL",
  eventType: "MEDICATION_REMINDER",
  result: "ok",
  reason: null,
};

describe("a due dose", () => {
  it("goes out on the enabled channels and never on the switched-off one", async () => {
    expect(await tick()).toEqual([
      {
        channel: "APNS",
        eventType: "MEDICATION_REMINDER",
        result: "skipped",
        reason: "apns_not_configured",
      },
      EMAIL,
    ]);
    expect(smtp.accepted()).toEqual([RECIPIENT]);
  });

  it("leaves out only the phone when the phone reminds on its own", async () => {
    await getPrismaClient().user.update({
      where: { id: USER_ID },
      data: { notificationPrefs: { medication: { clientManaged: true } } },
    });
    expect(await tick()).toEqual([
      {
        channel: "APNS",
        eventType: "MEDICATION_REMINDER",
        result: "skipped",
        reason: "client_managed",
      },
      EMAIL,
    ]);
    expect(smtp.accepted()).toEqual([RECIPIENT]);
  });
});
