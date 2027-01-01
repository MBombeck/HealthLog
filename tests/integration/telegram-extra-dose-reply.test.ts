/**
 * What the bot answers when the take it stored is an extra dose: it says so,
 * and names the doses still open. "Recorded as taken" alone read as if the
 * planned dose were answered. Every update goes through the webhook route and
 * the real database; only the calls to Telegram are held back.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.API_TOKEN_HMAC_KEY ??=
  "test-hmac-key-telegram-extra-dose-32-bytes-min-12345678";

const said = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/telegram", async (original) => ({
  ...(await original<typeof import("@/lib/telegram")>()),
  deleteMessage: vi.fn(async () => {}),
  answerTelegramCallbackQuery: vi.fn(
    async (_bot: string, _id: string, text: string) => {
      said.push(text);
    },
  ),
  sendTelegramMessage: vi.fn(
    async (_bot: string, _chat: string, text: string) => {
      said.push(text);
      return { ok: true, messageId: 9 };
    },
  ),
}));
vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { POST } from "@/app/api/telegram/webhook/route";
import { encrypt } from "@/lib/crypto";
import { telegramWebhookSecret } from "@/lib/telegram-webhook-secret";

import {
  at,
  daily,
  fromLast,
  run,
  start,
  type Journey,
  type Plan,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const chat = { id: 7777 };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  said.length = 0;
  await truncateAllTables(prisma);
});
afterEach(() => {
  vi.useRealTimers();
});

async function linked(
  plans: Plan[],
  taken: string[],
  {
    locale = "en",
    timeFormat = "H24",
    ...medication
  }: {
    locale?: string;
    timeFormat?: "H12" | "H24";
    name?: string;
    asNeeded?: boolean;
    deliveryForm?: "OTHER";
    appliedToSkin?: boolean;
  } = {},
): Promise<Journey> {
  const j = await start(plans, taken);
  await prisma.user.update({
    where: { id: j.user.id },
    data: {
      telegramEnabled: true,
      telegramChatId: String(chat.id),
      telegramBotToken: encrypt("1:bot"),
      locale,
      timeFormat,
    },
  });
  await prisma.medication.update({
    where: { id: j.medicationId },
    data: medication,
  });
  return j;
}

/** One update as Telegram delivers it, and the one answer to it. */
async function deliver(when: string, update: object): Promise<string> {
  vi.setSystemTime(at(when));
  said.length = 0;
  const res = await POST(
    new NextRequest("http://localhost/api/telegram/webhook", {
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": telegramWebhookSecret()! },
      body: JSON.stringify({ update_id: 1, ...update }),
    }),
  );
  expect(res.status).toBe(200);
  expect(said).toHaveLength(1);
  return said[0]!;
}
const tap = (when: string, data: string) =>
  deliver(when, {
    callback_query: {
      id: "tap",
      data,
      message: { message_id: 5, chat, from: { id: 1 } },
    },
  });
const say = (when: string, text: string) =>
  deliver(when, { message: { message_id: 6, text, chat } });
const doses = (when: string) =>
  prisma.medicationIntakeEvent.count({ where: { takenAt: at(when) } });

/**
 * Neither dose of the 5th is taken by 16:00, so an unnamed take is none of
 * them. The window of 08:00 has closed; 09:00 stays open until it is taken.
 */
const BESIDE_OPEN = [
  [daily("08:00"), fromLast(3, "09:00")],
  [...run("08:00", 1, 4), "2 09:00"],
] as const;
const besideOpen = (options?: Parameters<typeof linked>[2]) =>
  linked([...BESIDE_OPEN[0]], [...BESIDE_OPEN[1]], options);

describe("an extra dose beside an open one", () => {
  const SAID =
    "Tablet: taken, 16:00, as an extra dose\nThe 09:00 dose is still open.";

  it.each(["add", "taken"])("by the button %s", async (action) => {
    const j = await besideOpen();
    expect(await tap("5 16:00", `${action}:${j.medicationId}`)).toBe(SAID);
  });

  it("by /add and by a typed name", async () => {
    await besideOpen();
    expect(await say("5 16:00", "/add")).toBe(SAID);
    await truncateAllTables(prisma);
    await besideOpen();
    expect(await say("5 16:00", "taken Tablet")).toBe(`✅ ${SAID}`);
  });

  it.each([
    [
      { locale: "de" },
      "Tablet: genommen, 16:00, als zusätzliche Dosis\nDie Dosis um 09:00 ist noch offen.",
    ],
    [
      { timeFormat: "H12" as const },
      "Tablet: taken, 04:00 PM, as an extra dose\nThe 09:00 AM dose is still open.",
    ],
    [
      { deliveryForm: "OTHER" as const, appliedToSkin: true },
      "Tablet: applied, 16:00, as an extra dose\nThe 09:00 dose is still open.",
    ],
  ])("in the person's words and clock: %o", async (options, answer) => {
    const j = await besideOpen(options);
    expect(await tap("5 16:00", `add:${j.medicationId}`)).toBe(answer);
  });

  it("names the day of doses open since yesterday", async () => {
    const j = await linked(
      [fromLast(3, "08:00"), fromLast(2, "20:00")],
      ["1 08:00", "2 20:00"],
    );
    expect(await tap("5 16:00", `add:${j.medicationId}`)).toBe(
      "Tablet: taken, 16:00, as an extra dose\nThe 07/04, 08:00 dose is still open.\nThe 07/04, 20:00 dose is still open.",
    );
  });
});

describe("several open doses", () => {
  const open = (name: string) =>
    linked(
      [fromLast(3, "08:00"), fromLast(3, "12:00"), daily("20:00")],
      ["2 08:00", "2 12:00", ...run("20:00", 1, 4)],
      { name },
    );

  it("names each, the earliest first", async () => {
    const j = await open("Tablet");
    expect(await tap("5 16:00", `add:${j.medicationId}`)).toBe(
      "Tablet: taken, 16:00, as an extra dose\nThe 08:00 dose is still open.\nThe 12:00 dose is still open.",
    );
  });

  it("leaves out whole lines where Telegram would refuse the answer", async () => {
    const extra = ": taken, 16:00, as an extra dose";
    for (const [length, lines] of [
      [108, 2],
      [109, 1],
      [168, 0],
      // Not even the first line fits: the usual answer.
      [169, null],
    ] as const) {
      await truncateAllTables(prisma);
      const name = "T".repeat(length);
      const j = await open(name);
      const answer = await tap("5 16:00", `add:${j.medicationId}`);
      expect(answer.split("\n"), String(length)).toEqual(
        lines === null
          ? [`${name} recorded as taken.`]
          : [
              `${name}${extra}`,
              "The 08:00 dose is still open.",
              "The 12:00 dose is still open.",
            ].slice(0, lines + 1),
      );
      expect(answer.length).toBeLessThanOrEqual(200);
    }
  });
});

it("says extra dose where no dose is open", async () => {
  const j = await linked([daily("09:00")], run("09:00", 1, 5));
  expect(await tap("5 16:00", `add:${j.medicationId}`)).toBe(
    "Tablet: taken, 16:00, as an extra dose",
  );
});

describe("the usual answer stays", () => {
  const USUAL = "Tablet recorded as taken.";

  it("for the dose of the plan", async () => {
    const j = await linked([daily("09:00")], run("09:00", 1, 4));
    expect(await tap("5 16:00", `add:${j.medicationId}`)).toBe(USUAL);
  });

  it("for the next dose of a plan counted from the last one", async () => {
    const j = await linked([fromLast(3, "09:00")], ["3 09:00"]);
    expect(await tap("5 16:00", `add:${j.medicationId}`)).toBe(USUAL);
  });

  it.each([
    ["by its plan", [{ times: ["08:00"], asNeeded: true as const }], false],
    ["by its own switch", [daily("08:00")], true],
  ])("for a medication taken as needed, %s", async (_by, plans, asNeeded) => {
    const j = await linked(plans, [], { asNeeded });
    expect(await tap("5 16:00", `add:${j.medicationId}`)).toBe(USUAL);
  });
});

it("says a tap delivered twice is recorded already, not extra", async () => {
  const j = await besideOpen();
  const data = `add:${j.medicationId}`;
  await tap("5 16:00", data);
  expect(await tap("5 16:01", data)).toBe(
    "Tablet is already recorded as taken, 16:00",
  );
  expect(await doses("5 16:00")).toBe(1);
  expect(await doses("5 16:01")).toBe(0);
});
