import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: { user: { findFirst: vi.fn() } } }));

import { prisma } from "@/lib/db";
import { locales } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { alreadyRecordedReply } from "@/lib/telegram-already-recorded";

type Reply = Parameters<typeof alreadyRecordedReply>[0];

const user = { id: "user-1", timezone: "America/New_York" };

function row(over: Partial<Reply["row"]> = {}): Reply["row"] {
  return {
    takenAt: new Date("2026-06-05T18:02:00.000Z"),
    skipped: false,
    autoRecorded: false,
    autoMissed: false,
    deletedAt: null,
    ...over,
  } as Reply["row"];
}

function medication(
  over: Partial<Reply["medication"]> = {},
): Reply["medication"] {
  return {
    name: "Ramipril",
    deliveryForm: "ORAL",
    appliedToSkin: false,
    ...over,
  };
}

function reply(over: Partial<Reply> = {}) {
  return alreadyRecordedReply({
    user,
    locale: "en",
    medication: medication(),
    row: row(),
    onPlan: true,
    ...over,
  });
}

type Person = NonNullable<Awaited<ReturnType<typeof prisma.user.findFirst>>>;

function prefers(
  timeFormat: Person["timeFormat"],
  dateFormat: Person["dateFormat"] = "AUTO",
) {
  vi.mocked(prisma.user.findFirst).mockResolvedValue({
    timeFormat,
    dateFormat,
  } as Person);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-05T18:30:00Z") });
  prefers("H24");
  return () => vi.useRealTimers();
});

describe("the bot's answer to a dose that is already recorded", () => {
  it("names the time in the person's zone and where to record a second one", async () => {
    expect(await reply()).toBe(
      "Ramipril is already recorded as taken, 14:02\n" +
        "Was this another dose? Record it in HealthLog as an extra dose under “Log intake”.",
    );
  });

  it("follows the person's own time and date format", async () => {
    prefers("H12", "YMD");
    vi.setSystemTime(new Date("2026-06-07T12:00:00Z"));
    expect(await reply({ onPlan: false })).toMatch(
      /^Ramipril is already recorded as taken, 06-05, 02:02\sPM$/,
    );
  });

  it("asks nothing about a second dose after a skip", async () => {
    expect(await reply({ onPlan: undefined })).toBe(
      "Ramipril is already recorded as taken, 14:02",
    );
  });

  it.each([
    ["undone", { deletedAt: new Date() }],
    ["skipped since", { takenAt: null, skipped: true }],
  ])("names no time for a dose %s", async (_, over) => {
    expect(await reply({ row: row(over) })).toBe(
      "Ramipril was already recorded.",
    );
  });

  it("stays within what Telegram shows on a button tap", async () => {
    const text = await reply({
      medication: medication({ name: "R".repeat(120) }),
    });
    expect(text).toMatch(/taken, 14:02$/);
    expect(text.length).toBeLessThanOrEqual(200);
  });

  it("says applied for a cream", async () => {
    const cream = medication({ deliveryForm: "OTHER", appliedToSkin: true });
    expect(await reply({ medication: cream, onPlan: false })).toBe(
      "Ramipril is already recorded as applied, 14:02",
    );
  });

  it.each(locales)(
    "has room for the hint beside a long name and a day in %s",
    async (locale) => {
      prefers("H12", "YMD");
      vi.setSystemTime(new Date("2027-06-07T12:00:00Z"));
      const name = "N".repeat(40);
      const form = getServerTranslator(locale).t(
        "medications.intakeForm.title",
      );
      for (const appliedToSkin of [false, true]) {
        const text = await reply({
          locale,
          medication: medication({
            name,
            deliveryForm: "OTHER",
            appliedToSkin,
          }),
        });
        expect(text).toContain(name);
        expect(text).toContain(form);
        expect(text).not.toMatch(/[{}]/);
        expect(text.length).toBeLessThanOrEqual(200);
      }
    },
  );
});
