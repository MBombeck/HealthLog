/**
 * A button on a dose reminder answers the dose of its own message, however old
 * the message is.
 *
 * Every answer used to drop the stored messages of the medication, while their
 * buttons stayed in the chat. A second message of the 08:00 dose, tapped in the
 * afternoon, then went by the clock: it was stored on the 12:00 dose, which
 * nobody had taken and which was not asked for any more.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { encrypt } from "@/lib/crypto";
import { getPhaseKeyboard } from "@/lib/jobs/reminder-phases";
import { deleteMessage } from "@/lib/telegram";
import { namedDoseOf } from "@/lib/telegram-dose-button";
import { handleCallback } from "@/lib/telegram-webhook-handlers";
import { zonedWallClockToUtc } from "@/lib/tz/wall-clock";

import { getPrismaClient, truncateAllTables } from "./setup";

const replies = vi.hoisted((): string[] => []);
vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));
vi.mock("@/lib/telegram", async (original) => ({
  ...(await original<typeof import("@/lib/telegram")>()),
  answerTelegramCallbackQuery: vi.fn(
    async (_bot: string, _id: string, text: string) => {
      replies.push(text);
    },
  ),
  deleteMessage: vi.fn(async () => {}),
}));

const TZ = "Europe/Berlin";
const REFUSED =
  "This reminder can no longer be answered here. Please record the dose in HealthLog.";
const prisma = getPrismaClient();
let userId: string;
let medicationId: string;

/** "08 12:04" is the 8th of July, on the person's clock. */
function at(text: string): Date {
  const [day, hour, minute] = text.split(/[ :]/).map(Number);
  return zonedWallClockToUtc({ year: 2026, month: 7, day, hour, minute }, TZ);
}

const line = (...times: string[]) => ({
  windowStart: times[0],
  windowEnd: times[times.length - 1],
  timesOfDay: times,
});

async function start(lines: ReturnType<typeof line>[]) {
  const user = await prisma.user.create({
    data: {
      username: "buttons",
      email: "buttons@example.test",
      timezone: TZ,
      locale: "en",
      telegramEnabled: true,
      telegramChatId: "7777",
      telegramBotToken: encrypt("1:bot"),
    },
  });
  userId = user.id;
  const medication = await prisma.medication.create({
    data: {
      userId,
      name: "Example",
      dose: "1",
      createdAt: at("06 00:00"),
      startsOn: new Date("2026-07-06T00:00:00.000Z"),
      schedules: { create: lines },
    },
  });
  medicationId = medication.id;
}

type Verb = "taken" | "skip" | "snooze";
interface Message {
  id: number;
  dose: string;
  phase?: "GREEN" | "YELLOW";
}
const FIRST: Message = { id: 1, dose: "08 08:00" };
const SECOND: Message = { id: 2, dose: "08 08:00", phase: "YELLOW" };
const NOON: Message = { id: 3, dose: "08 12:00" };

/** How a button is told its dose. */
type Kind = "carried" | "stored" | "lost";

/** Stores the message as the sender does for a button without a dose. */
async function store({ id, dose, phase = "GREEN" }: Message) {
  const named = namedDoseOf(at(dose), TZ);
  const schedules = await prisma.medicationSchedule.findMany({
    where: { medicationId },
  });
  const schedule = schedules.find((s) =>
    s.timesOfDay.includes(named.timeOfDay),
  );
  await prisma.telegramReminderMessage.create({
    data: {
      recipientUserId: userId,
      medicationId,
      scheduleId: schedule!.id,
      chatId: "7777",
      messageId: id,
      phase,
      ...named,
    },
  });
}

async function tap(when: string, verb: Verb, message: Message, kind: Kind) {
  vi.setSystemTime(at(when));
  const data = getPhaseKeyboard(
    message.phase ?? "GREEN",
    medicationId,
    "en",
    60,
    null,
    kind === "carried" ? namedDoseOf(at(message.dose), TZ) : null,
  )
    .inline_keyboard.flat()
    .find((button) => button.callback_data.startsWith(verb))!.callback_data;
  replies.length = 0;
  vi.mocked(deleteMessage).mockClear();
  await handleCallback({
    update_id: 1,
    callback_query: {
      id: "tap",
      data,
      message: { message_id: message.id, chat: { id: 7777 }, from: { id: 1 } },
    },
  });
  expect(replies).toHaveLength(1);
  return replies[0];
}

/** Every recorded dose: the slot, and when it was taken. */
async function recorded() {
  const clock = (d: Date) => {
    const { date, timeOfDay } = namedDoseOf(d, TZ);
    return `${date.slice(8)} ${timeOfDay}`;
  };
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: {
      medicationId,
      deletedAt: null,
      OR: [{ takenAt: { not: null } }, { skipped: true }],
    },
    orderBy: { scheduledFor: "asc" },
  });
  return rows.map(
    (r) =>
      `${clock(r.scheduledFor)} ${r.takenAt ? `taken ${clock(r.takenAt)}` : "skipped"}`,
  );
}

const snoozedUntil = async () =>
  (await prisma.medication.findUniqueOrThrow({ where: { id: medicationId } }))
    .snoozedUntil;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at("06 00:00"));
  await truncateAllTables(prisma);
});
afterEach(() => {
  vi.useRealTimers();
});

describe.each([
  { plan: "two lines", lines: [line("08:00"), line("12:00")] },
  { plan: "one line with two times", lines: [line("08:00", "12:00")] },
])("$plan", ({ lines }) => {
  beforeEach(() => start(lines));

  describe.each<{ kind: Kind }>([{ kind: "carried" }, { kind: "stored" }])(
    "the dose is $kind",
    ({ kind }) => {
      beforeEach(async () => {
        if (kind === "stored") {
          for (const message of [FIRST, SECOND, NOON]) await store(message);
        }
      });

      it("a second message of a dose already taken stores nothing", async () => {
        await tap("08 12:04", "taken", FIRST, kind);
        const reply = await tap("08 14:30", "taken", SECOND, kind);
        expect(reply).toContain("12:04");
        expect(await recorded()).toEqual(["08 08:00 taken 08 12:04"]);
        // The noon dose is still there to be answered.
        await tap("08 14:31", "taken", NOON, kind);
        expect(await recorded()).toEqual([
          "08 08:00 taken 08 12:04",
          "08 12:00 taken 08 14:31",
        ]);
      });

      it("the older dose is stored after the later one was answered", async () => {
        await tap("08 12:04", "taken", NOON, kind);
        await tap("08 14:30", "taken", FIRST, kind);
        expect(await recorded()).toEqual([
          "08 08:00 taken 08 14:30",
          "08 12:00 taken 08 12:04",
        ]);
      });

      it("a skip answers its own dose once, and a take still replaces it", async () => {
        await tap("08 12:04", "skip", FIRST, kind);
        expect(await tap("08 14:30", "skip", SECOND, kind)).toBe(
          "08:00 AM: Example was already recorded.",
        );
        expect(await recorded()).toEqual(["08 08:00 skipped"]);
        // Taken after all, and the answer says which dose that was.
        expect(await tap("08 14:31", "taken", SECOND, kind)).toBe(
          "08:00 AM: Example recorded as taken.",
        );
        expect(await recorded()).toEqual(["08 08:00 taken 08 14:31"]);
      });

      it("a skip on a dose already taken stores nothing", async () => {
        await tap("08 12:04", "taken", FIRST, kind);
        expect(await tap("08 14:30", "skip", SECOND, kind)).toContain("12:04");
        expect(await recorded()).toEqual(["08 08:00 taken 08 12:04"]);
      });

      it("the same message twice is one dose", async () => {
        await tap("08 12:04", "taken", FIRST, kind);
        await tap("08 14:30", "taken", FIRST, kind);
        expect(await recorded()).toEqual(["08 08:00 taken 08 12:04"]);
      });

      it("later leaves every message on its own dose", async () => {
        expect(await tap("08 09:05", "snooze", FIRST, kind)).toBe(
          "Example snoozed for 60\u00a0min.",
        );
        expect(await snoozedUntil()).toEqual(at("08 10:05"));
        await tap("08 12:05", "taken", SECOND, kind);
        await tap("08 12:06", "taken", NOON, kind);
        expect(await recorded()).toEqual([
          "08 08:00 taken 08 12:05",
          "08 12:00 taken 08 12:06",
        ]);
      });

      it("later on a dose already taken does not put off the next one", async () => {
        await tap("08 11:20", "taken", FIRST, kind);
        expect(await tap("08 11:35", "snooze", SECOND, kind)).toContain(
          "11:20",
        );
        expect(await snoozedUntil()).toBeNull();
      });

      it("later on a dose long missed does not put off another one", async () => {
        await tap("08 12:10", "taken", NOON, kind);
        expect(await tap("08 22:00", "snooze", FIRST, kind)).toBe(REFUSED);
        expect(await snoozedUntil()).toBeNull();
        expect(deleteMessage).not.toHaveBeenCalled();
      });

      it("yesterday's message answers yesterday's dose", async () => {
        const yesterday = { id: 9, dose: "07 12:00" };
        if (kind === "stored") await store(yesterday);
        await tap("08 08:05", "taken", yesterday, kind);
        expect(await recorded()).toEqual(["07 12:00 taken 08 08:05"]);
      });

      it.each<{ verb: Verb; says: string }>([
        { verb: "taken", says: "Example recorded as taken." },
        { verb: "skip", says: "Example skipped." },
      ])("$verb on a button from days ago names its day", async (c) => {
        const old = { id: 9, dose: "06 08:00" };
        if (kind === "stored") await store(old);
        const reply = await tap("09 08:05", c.verb, old, kind);
        expect(reply).toMatch(/07\/06/);
        expect(reply).toMatch(/08:00\sAM/);
        expect(reply.endsWith(`: ${c.says}`)).toBe(true);
      });
    },
  );

  it.each<Verb>(["taken", "skip", "snooze"])(
    "%s on a message whose dose is not known any more stores nothing",
    async (verb) => {
      expect(await tap("08 12:04", verb, FIRST, "lost")).toBe(REFUSED);
      expect(await recorded()).toEqual([]);
      expect(await snoozedUntil()).toBeNull();
      // Still in the chat: the dose is not recorded yet.
      expect(deleteMessage).not.toHaveBeenCalled();
    },
  );

  it("a button of a time the plan never had stores nothing", async () => {
    const message = { id: 8, dose: "08 10:17" };
    expect(await tap("08 12:04", "taken", message, "carried")).toBe(REFUSED);
    expect(await recorded()).toEqual([]);
  });
});
