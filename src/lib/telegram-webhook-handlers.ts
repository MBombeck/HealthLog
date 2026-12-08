import { textEquals } from "@/lib/db-like";
import { activeAccount } from "@/lib/account-deletion/active-account";
import { prisma } from "@/lib/db";
import { isP2025 } from "@/lib/prisma-errors";
import { decrypt } from "@/lib/crypto";
import {
  answerTelegramCallbackQuery,
  deleteMessage,
  editMessageText,
  sendTelegramMessage,
  type TelegramReplyKeyboard,
} from "@/lib/telegram";
import {
  adherenceView,
  helpView,
  labsView,
  mainMenu,
  medsView,
  moodView,
  todayView,
  type MenuView,
} from "@/lib/telegram-bot-menu";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { locales, type Locale } from "@/lib/i18n/config";
import { foldForMatch } from "@/lib/i18n/fold-for-match";
import { wallClockInTz } from "@/lib/tz/wall-clock";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import {
  logTelegramMood,
  attachTelegramMoodNote,
} from "@/lib/mood/create-from-telegram";
import { scheduleTelegramAutoDelete } from "@/lib/telegram-cleanup";
import {
  applyCanonicalSlotWrite,
  resolveForcedSlotForWrite,
  resolveSlotForWriteByBand,
} from "@/lib/medications/scheduling/slot-upsert";
import { localHmAsUtc } from "@/lib/tz/local-day";
import { TRACKED_INTAKE_WHERE } from "@/lib/medications/intake-tracking";
import { consumeForIntake, restoreForIntake } from "@/lib/medications/inventory/consumption";
import { invalidateUserMedications } from "@/lib/cache/invalidate";
import { refreshDoseSlot } from "@/lib/medications/dose-day-refresh";
import {
  SATISFIABLE_REMINDER_SELECT,
  satisfyReminder,
} from "@/lib/measurement-reminders/satisfy";
import { replyWithAgent } from "@/lib/telegram-agent";
import {
  deleteDigestMessage,
  dosesNaggedOn,
  markDosesTaken,
  sendEveningDigest,
} from "@/lib/telegram-digest";
import {
  isTelegramCapturableType,
  logTelegramMeasurement,
} from "@/lib/measurements/create-from-telegram";
// Every Telegram path that offers, records or snoozes a dose resolves the
// medication here: tracked, active, course not ended, Medications module on.
import {
  findTelegramDoseMedication,
  listTelegramDoseMedications,
} from "@/lib/telegram-dose-medications";
import { answerDoseSnooze } from "@/lib/telegram-dose-snooze";
import { GREETING_WORDS, HELP_WORDS } from "@/lib/telegram-bare-words";
import { markMedicationSkipped } from "@/lib/telegram-dose-writes";

/**
 * Telegram webhook update handlers, split out of
 * `src/app/api/telegram/webhook/route.ts` (v1.28.26 file-size split —
 * pure code motion, no behaviour change) so the route stays a thin
 * shell: rate limit, shared-secret check, JSON parse, dispatch. The
 * callback (button-tap) and free-text paths plus their medication /
 * mood / measurement helpers live here. The userId is always resolved
 * from the linked chat via `findTelegramUser` — never from the payload.
 */

/**
 * True when the whole message is one of `words`. Folded on both sides, so the
 * comparison is case-, accent- and punctuation-insensitive; anchored to the
 * whole message, so "help me log my weight" is not swallowed as a command.
 */
function isBareCommandWord(text: string, words: readonly string[]): boolean {
  const folded = foldForMatch(text);
  return folded !== "" && words.includes(folded);
}

export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id?: number;
    text?: string;
    chat?: { id: number | string };
    reply_to_message?: {
      message_id?: number;
    };
  };
  callback_query?: {
    id: string;
    data?: string;
    from?: { id?: number | string };
    message?: {
      message_id?: number;
      chat?: { id: number | string };
    };
  };
}

function toChatId(value: number | string | undefined | null): string | null {
  if (value === undefined || value === null) return null;
  return String(value);
}

function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * Resolve the bot locale for an existing Telegram user.
 *
 * Defaults to "de" when User.locale is null — existing bots were set up in
 * German and we don't want to silently flip them. Users who have switched
 * the UI to English (User.locale = "en") get an English bot too.
 */
function resolveBotLocale(value: string | null | undefined): Locale {
  if (value && (locales as readonly string[]).includes(value)) {
    return value as Locale;
  }
  return "de";
}

async function cleanupReminderTracking(
  recipientUserId: string,
  medicationId: string,
): Promise<void> {
  try {
    await prisma.telegramReminderMessage.deleteMany({
      where: {
        recipientUserId,
        medicationId,
        medication: { userId: recipientUserId },
      },
    });
  } catch {
    // Best-effort cleanup
  }
}

/**
 * A managed-record reminder is tracked under the Guardian recipient so a
 * replacement can delete the prior message. Its callback must never mutate
 * the managed record, even if a crafted Telegram update supplies action data.
 */
async function isManagedReminderCallback(input: {
  recipientUserId: string;
  chatId: string;
  messageId: number;
}): Promise<boolean> {
  const reminder = await prisma.telegramReminderMessage.findFirst({
    where: {
      recipientUserId: input.recipientUserId,
      chatId: input.chatId,
      messageId: input.messageId,
    },
    select: { medication: { select: { userId: true } } },
  });
  return (
    reminder?.medication?.userId !== undefined &&
    reminder.medication.userId !== input.recipientUserId
  );
}

// The auto-delete window lives in `scheduleTelegramAutoDelete`, so the inbound
// (free-text) and outbound (unanswered prompt) paths agree on it.
async function scheduleAutoDelete(
  userId: string,
  chatId: string,
  messageIds: number[],
): Promise<void> {
  await scheduleTelegramAutoDelete(userId, chatId, messageIds);
}

async function findTelegramUser(chatId: string) {
  return prisma.user.findFirst({
    where: activeAccount({
      telegramEnabled: true,
      telegramChatId: chatId,
      telegramBotToken: { not: null },
    }),
    select: {
      id: true,
      telegramBotToken: true,
      locale: true,
      // Pulled into the select so the post-write dose-day refresh can
      // anchor the user's local day.
      timezone: true,
    },
  });
}

// ── Button menu ─────────────────────────────────────────────────────────────
//
// One screen at a time: a section arrives as its own message and the buttons
// inside it rewrite that message in place (`editMessageText`), so navigating
// never fills the chat with dead menus. The reply keyboard under the input
// field is the discovery surface — its labels are localized copies of the same
// sections, matched on the folded text, so tapping a button and typing the
// slash command reach the same renderer.

type MenuSection =
  | "main"
  | "today"
  | "meds"
  | "adherence"
  | "labs"
  | "mood"
  | "help";

/**
 * The Mini App origin, or null when this install cannot host one: Telegram
 * only opens `web_app` buttons over public HTTPS, and silently does nothing on
 * a plain-http self-host. Null drops the button instead of dangling.
 */
function publicWebAppUrl(): string | null {
  const raw = process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL;
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return null;
    if (["localhost", "127.0.0.1", "::1"].includes(url.hostname)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Reply-keyboard labels, in the order they are laid out. */
const REPLY_MENU_ENTRIES: { key: string; section: MenuSection }[] = [
  { key: "telegram.menuToday", section: "today" },
  { key: "telegram.menuMeds", section: "meds" },
  { key: "telegram.menuAdherence", section: "adherence" },
  { key: "telegram.menuLabs", section: "labs" },
  { key: "telegram.menuMood", section: "mood" },
  { key: "telegram.menuHelp", section: "help" },
];

/** Slash commands that open a section directly. */
const SLASH_MENU: Record<string, MenuSection> = {
  "/menu": "main",
  "/today": "today",
  "/meds": "meds",
  "/stats": "adherence",
  "/labs": "labs",
  "/mood": "mood",
  "/app": "main",
  "/help": "help",
};

function replyKeyboardFor(locale: Locale): TelegramReplyKeyboard {
  const { t } = getServerTranslator(locale);
  return {
    keyboard: [
      [
        { text: t("telegram.menuToday") },
        { text: t("telegram.menuMeds") },
      ],
      [
        { text: t("telegram.menuAdherence") },
        { text: t("telegram.menuLabs") },
      ],
      [
        { text: t("telegram.menuMood") },
        { text: t("telegram.menuHelp") },
      ],
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

/** A tapped reply-keyboard label, folded like every other bare-word match. */
function resolveMenuText(text: string, locale: Locale): MenuSection | null {
  const folded = foldForMatch(text);
  if (!folded) return null;
  const { t } = getServerTranslator(locale);
  for (const entry of REPLY_MENU_ENTRIES) {
    if (foldForMatch(t(entry.key)) === folded) return entry.section;
  }
  return null;
}

async function renderMenuSection(
  section: MenuSection,
  user: { id: string; timezone: string | null },
  locale: Locale,
): Promise<MenuView> {
  const webAppUrl = publicWebAppUrl();
  switch (section) {
    case "today":
      return todayView(user.id, user.timezone, locale);
    case "meds":
      return medsView(user.id, locale);
    case "adherence":
      return adherenceView(user.id, locale);
    case "labs":
      return labsView(user.id, user.timezone, locale);
    case "mood":
      return moodView(locale);
    case "help":
      return helpView(locale, webAppUrl);
    case "main":
    default:
      return mainMenu(locale, webAppUrl);
  }
}

/**
 * v1.16.9 — the slot a Telegram action should converge onto.
 *
 * The reminder context knows its own slot: the dispatcher records every
 * reminder message as a `TelegramReminderMessage` row carrying the
 * local `date` + `timeOfDay` of the dose it fired for. When the action
 * callback carries the chat/message ids, that row names the EXACT slot
 * — preferred over band attribution, which would orphan a confirmation
 * tapped hours after the reminder (band closed → ad-hoc) even though
 * the user is answering a specific dose prompt.
 *
 * Returns the canonical band anchor (validated against the schedule's
 * real slots), or `null` when no reminder row matches / the instant is
 * not a real slot — the caller then falls back to band attribution.
 */
async function resolveReminderSlot(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  chatId: string;
  messageId: number;
}): Promise<Date | null> {
  const reminder = await prisma.telegramReminderMessage.findFirst({
    where: {
      recipientUserId: input.userId,
      medicationId: input.medicationId,
      chatId: input.chatId,
      messageId: input.messageId,
    },
    select: { date: true, timeOfDay: true },
  });
  if (!reminder) return null;
  const instant = reminderLocalInstant(
    reminder.date,
    reminder.timeOfDay,
    input.userTz,
  );
  if (!instant) return null;
  // Validate against the medication's real band anchors so a stale or
  // malformed reminder row can never park a dose on a non-slot instant.
  return resolveForcedSlotForWrite({
    userId: input.userId,
    medicationId: input.medicationId,
    userTz: input.userTz,
    slotInstant: instant,
  });
}

/**
 * Mint the UTC instant of local `timeOfDay` on the local calendar day
 * `date` (YYYY-MM-DD) in `tz`. Probes a reference instant a day either
 * side of UTC noon so the result is correct in every zone offset, then
 * derives the DST-correct instant via `localHmAsUtc`.
 */
function reminderLocalInstant(
  date: string,
  timeOfDay: string,
  tz: string,
): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(timeOfDay)) {
    return null;
  }
  const [hour, minute] = timeOfDay.split(":").map(Number);
  const base = new Date(`${date}T12:00:00.000Z`);
  if (Number.isNaN(base.getTime())) return null;
  for (const shiftDays of [0, -1, 1]) {
    const ref = new Date(base.getTime() + shiftDays * 24 * 60 * 60 * 1000);
    const parts = wallClockInTz(ref, tz);
    const localDay = `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(
      parts.day,
    ).padStart(2, "0")}`;
    if (localDay === date) return localHmAsUtc(ref, tz, hour, minute);
  }
  return null;
}

async function markMedicationTaken(
  userId: string,
  medicationId: string,
  idempotencyKey: string,
  locale: Locale,
  userTz: string | null,
  reminderRef?: { chatId: string; messageId: number },
): Promise<{ ok: boolean; message: string; medicationName?: string }> {
  const { t } = getServerTranslator(locale);
  const medication = await prisma.medication.findFirst({
    where: { id: medicationId, userId, active: true, ...TRACKED_INTAKE_WHERE },
    select: { id: true, name: true },
  });
  if (!medication) {
    return { ok: false, message: t("telegram.errorMedicationInactive") };
  }

  const existing = await prisma.medicationIntakeEvent.findFirst({
    where: { userId, medicationId: medication.id, idempotencyKey },
    select: { id: true },
  });

  let scheduledFor: Date | null = null;
  if (!existing) {
    const takenAt = new Date();
    const tz = userTz || DEFAULT_TIMEZONE;

    // v1.16.9 — converge onto the slot's canonical row instead of bare-
    // creating a second row anchored at `now`. The old shape left the
    // worker-minted pending REMINDER row open: the slot later auto-missed
    // and compliance punished a dose the user explicitly confirmed.
    // Prefer the reminder's own slot (the message names the dose it fired
    // for); fall back to band attribution on the tap instant.
    let canonicalSlot: Date | null = reminderRef
      ? await resolveReminderSlot({
          userId,
          medicationId: medication.id,
          userTz: tz,
          chatId: reminderRef.chatId,
          messageId: reminderRef.messageId,
        })
      : null;
    if (canonicalSlot === null) {
      const attribution = await resolveSlotForWriteByBand({
        userId,
        medicationId: medication.id,
        userTz: tz,
        takenAt,
      });
      canonicalSlot = attribution.slotInstant;
    }

    // The intake write and the snooze reset commit atomically — a
    // recorded dose must never leave the medication snoozed-out of its
    // own reminders, and a snooze reset must never land without the dose
    // (the pre-band shape used a batch transaction here; the slot
    // convergence dropped it). The canonical slot write accepts the
    // transaction client; its P2002 race-recovery cannot continue inside
    // an aborted Postgres transaction, so the rare create race rolls the
    // whole write back instead of converging in place — Telegram
    // redelivers the non-200 update and the retry finds the raced row.
    const written = await prisma.$transaction(async (tx) => {
      let slotScheduledFor: Date;
      let eventId: string;
      // v1.16.10 — only a genuine pending→taken transition may consume
      // inventory units; a redelivered button press converging onto an
      // already-taken slot row (including a pre-stamp row) must not.
      let consumedTransition = true;
      if (canonicalSlot) {
        const applied = await applyCanonicalSlotWrite({
          client: tx,
          userId,
          medicationId: medication.id,
          canonicalSlot,
          takenAt,
          skipped: false,
          isExplicitTaken: true,
          isExplicitSkip: false,
          idempotencyKey,
          createSource: "REMINDER",
          attributionSource: "AUTO",
        });
        slotScheduledFor = applied.row.scheduledFor;
        eventId = applied.row.id;
        consumedTransition = applied.consumedTransition;
      } else {
        // Ad-hoc / PRN — standalone row under the documented contract
        // (`scheduledFor = takenAt`).
        const created = await tx.medicationIntakeEvent.create({
          data: {
            userId,
            medicationId: medication.id,
            scheduledFor: takenAt,
            takenAt,
            skipped: false,
            source: "REMINDER",
            idempotencyKey,
          },
        });
        slotScheduledFor = created.scheduledFor;
        eventId = created.id;
      }
      await tx.medication.update({
        where: { id: medication.id },
        data: { snoozedUntil: null },
      });
      return { slotScheduledFor, eventId, consumedTransition };
    });
    scheduledFor = written.slotScheduledFor;
    // v1.16.10 — the button confirmed a take; consume inventory units.
    // Runs after the intake transaction committed (the dose record must
    // never hinge on the stock write); the stamp keeps a Telegram
    // redelivery exactly-once and the transition gate keeps a re-press
    // on an already-taken slot from decrementing through a pre-stamp
    // row.
    if (written.consumedTransition) {
      await consumeForIntake({
        client: prisma,
        userId,
        medicationId: medication.id,
        eventId: written.eventId,
        intakeAt: takenAt,
      });
    }
    // The confirmation must reflect on the next read (today feed, card
    // pill, compliance) rather than wait out the cache TTL.
    invalidateUserMedications(userId, { evict: true });
  }

  // v1.4.39 — refresh the compliance rollup for the
  // affected day so the next read after the cache miss reflects the
  // new dose. Only fires when the write landed a row.
  if (scheduledFor) {
    await refreshDoseSlot({
      userId,
      medicationId: medication.id,
      scheduledFor,
      tz: userTz,
    });
  }

  return {
    ok: true,
    message: existing
      ? t("telegram.alreadyRecorded", { name: medication.name })
      : t("telegram.recordedAsTaken", { name: medication.name }),
    medicationName: medication.name,
  };
}

export async function handleCallback(update: TelegramUpdate) {
  const callback = update.callback_query;
  if (!callback) return;

  const chatId =
    toChatId(callback.message?.chat?.id) ?? toChatId(callback.from?.id);
  if (!chatId) return;

  const user = await findTelegramUser(chatId);
  if (!user?.telegramBotToken) return;
  const botToken = decrypt(user.telegramBotToken);
  const locale = resolveBotLocale(user.locale);
  const { t } = getServerTranslator(locale);

  const data = callback.data ?? "";
  const messageId = callback.message?.message_id;

  if (
    messageId !== undefined &&
    /^(taken|snooze|skip|ack):/.test(data) &&
    (await isManagedReminderCallback({
      recipientUserId: user.id,
      chatId,
      messageId,
    }))
  ) {
    await answerTelegramCallbackQuery(
      botToken,
      callback.id,
      t("telegram.errorInvalidAction"),
    );
    return;
  }

  // ── Evening digest: "сегодня принято всё" and per-dose answers ─────────
  // The digest names the doses it saw; the tap records them against their
  // own slot instants (not "now"), so a whole day of unlogged pills still
  // lands on the right rows and the compliance rollup credits the day.
  if (data.startsWith("dall:") || data.startsWith("dmed:")) {
    const parts = data.split(":");
    const dateStr = parts[1] ?? "";
    const medicationId = data.startsWith("dmed:") ? parts[2] : undefined;
    const slotHm = data.startsWith("dmed:")
      ? parts.slice(3).join(":")
      : undefined;
    const tz = user.timezone || DEFAULT_TIMEZONE;
    const doses = await dosesNaggedOn(user.id, dateStr, tz, {
      medicationId: medicationId || undefined,
      timeOfDay: slotHm || undefined,
    });
    const outcome = await markDosesTaken({ userId: user.id, tz, doses });
    const answer =
      outcome.marked === 0
        ? "Уже отмечено"
        : `✅ Отмечено: ${outcome.names.join(", ")}`;
    await answerTelegramCallbackQuery(botToken, callback.id, answer);
    await deleteDigestMessage(botToken, chatId, messageId);
    return;
  }

  // ── Menu navigation: rewrite the same message ──────────────────────────
  if (data.startsWith("menu:")) {
    const section = data.slice("menu:".length) as MenuSection;
    await answerTelegramCallbackQuery(botToken, callback.id);
    if (messageId === undefined) return;
    const view = await renderMenuSection(section, user, locale);
    await editMessageText(botToken, chatId, messageId, view.text, {
      parseMode: "HTML",
      replyMarkup: view.keyboard,
    });
    return;
  }

  // ── "Skip this dose" from the menu's Today screen ──────────────────────
  // Deliberately narrower than the reminder's `skip:` button: that one also
  // snoozes the medication for the rest of the local day, which would silence
  // the evening dose of a twice-daily medication. Here the person is looking
  // at the whole day and skipping ONE slot.
  if (data.startsWith("mskip:")) {
    const eventId = data.slice("mskip:".length).trim();
    const event = eventId
      ? await prisma.medicationIntakeEvent.findFirst({
          where: { id: eventId, userId: user.id, deletedAt: null },
          select: {
            id: true,
            medicationId: true,
            scheduledFor: true,
            takenAt: true,
            skipped: true,
            medication: { select: { name: true } },
          },
        })
      : null;

    if (!event) {
      await answerTelegramCallbackQuery(
        botToken,
        callback.id,
        t("telegram.skipNoPending"),
      );
      return;
    }

    if (!event.skipped && !event.takenAt) {
      await prisma.medicationIntakeEvent.update({
        where: { id: event.id },
        data: { skipped: true, takenAt: null },
      });
      // A previously-taken slot keeps its inventory consumption stamp; refund
      // it, exactly like the reminder's skip path does.
      await restoreForIntake({
        client: prisma,
        userId: user.id,
        eventId: event.id,
      });
      invalidateUserMedications(user.id, { evict: true });
      await refreshDoseSlot({
        userId: user.id,
        medicationId: event.medicationId,
        scheduledFor: event.scheduledFor,
        tz: user.timezone,
      });
    }

    await answerTelegramCallbackQuery(
      botToken,
      callback.id,
      t("telegram.skippedSlot", { name: event.medication.name }),
    );
    if (messageId === undefined) return;
    const view = await todayView(user.id, user.timezone, locale);
    await editMessageText(botToken, chatId, messageId, view.text, {
      parseMode: "HTML",
      replyMarkup: view.keyboard,
    });
    return;
  }

  if (data.startsWith("taken:")) {
    const medicationId = data.slice("taken:".length).trim();
    if (!medicationId) {
      await answerTelegramCallbackQuery(
        botToken,
        callback.id,
        t("telegram.errorInvalidAction"),
      );
      return;
    }

    const msgId = messageId ?? "na";
    const idempotencyKey =
      `telegram:cb:${chatId}:${msgId}:${medicationId}`.slice(0, 128);

    const result = await markMedicationTaken(
      user.id,
      medicationId,
      idempotencyKey,
      locale,
      user.timezone,
      messageId !== undefined ? { chatId, messageId } : undefined,
    );
    await answerTelegramCallbackQuery(botToken, callback.id, result.message);
    if (messageId) {
      await deleteMessage(botToken, chatId, messageId);
    }
    await cleanupReminderTracking(user.id, medicationId);
  } else if (data.startsWith("snooze:")) {
    await answerDoseSnooze({
      data,
      user,
      t,
      reply: (text) => answerTelegramCallbackQuery(botToken, callback.id, text),
      done: async (medicationId) => {
        if (messageId) await deleteMessage(botToken, chatId, messageId);
        await cleanupReminderTracking(user.id, medicationId);
      },
    });
  } else if (data.startsWith("skip:")) {
    const medicationId = data.slice("skip:".length).trim();
    if (!medicationId) {
      await answerTelegramCallbackQuery(
        botToken,
        callback.id,
        t("telegram.errorInvalidAction"),
      );
      return;
    }

    const medication = await findTelegramDoseMedication(
      user.id,
      user.timezone,
      { id: medicationId },
    );
    if (!medication) {
      await answerTelegramCallbackQuery(
        botToken,
        callback.id,
        t("telegram.errorMedicationNotFound"),
      );
      return;
    }

    const skip = await markMedicationSkipped({
      userId: user.id,
      userTz: user.timezone,
      medicationId: medication.id,
      chatId,
      messageId,
    });
    const name = medication.name;
    await answerTelegramCallbackQuery(
      botToken,
      callback.id,
      skip === "alreadyTaken"
        ? t("telegram.alreadyRecorded", { name })
        : t("telegram.skipped", { name }),
    );
    if (messageId) await deleteMessage(botToken, chatId, messageId);
    await cleanupReminderTracking(user.id, medicationId);
  } else if (data.startsWith("ack:")) {
    const medicationId = data.slice("ack:".length).trim();
    if (!medicationId) {
      await answerTelegramCallbackQuery(
        botToken,
        callback.id,
        t("telegram.errorInvalidAction"),
      );
      return;
    }

    const medication = await prisma.medication.findFirst({
      where: { id: medicationId, userId: user.id },
      select: { id: true, name: true },
    });

    await answerTelegramCallbackQuery(
      botToken,
      callback.id,
      medication
        ? t("telegram.confirmed", { name: medication.name })
        : t("telegram.genericConfirmed"),
    );
    if (messageId) {
      await deleteMessage(botToken, chatId, messageId);
    }
    await cleanupReminderTracking(user.id, medicationId);
  } else if (data.startsWith("add:")) {
    // Format: "add:{medicationId}" or "add:{medicationId}:umid:{userMsgId}"
    const withoutPrefix = data.slice("add:".length);
    const umidIdx = withoutPrefix.indexOf(":umid:");
    const medicationId =
      umidIdx >= 0 ? withoutPrefix.slice(0, umidIdx) : withoutPrefix.trim();
    if (!medicationId) {
      await answerTelegramCallbackQuery(
        botToken,
        callback.id,
        t("telegram.errorInvalidAction"),
      );
      return;
    }

    const msgId = messageId ?? "na";
    const idempotencyKey =
      `telegram:add:${chatId}:${msgId}:${medicationId}`.slice(0, 128);

    const result = await markMedicationTaken(
      user.id,
      medicationId,
      idempotencyKey,
      locale,
      user.timezone,
    );
    await answerTelegramCallbackQuery(botToken, callback.id, result.message);
    if (messageId) {
      await deleteMessage(botToken, chatId, messageId);
    }
    // Also delete the user's /add command message if encoded
    const userMsgMatch = data.match(/:umid:(\d+)$/);
    if (userMsgMatch) {
      const userMsgId = parseInt(userMsgMatch[1], 10);
      if (Number.isFinite(userMsgId)) {
        await deleteMessage(botToken, chatId, userMsgId).catch(() => {});
      }
    }
  } else if (data.startsWith("cancel_add")) {
    // Delete the bot's selection message
    if (messageId) {
      await deleteMessage(botToken, chatId, messageId);
    }
    // Delete the user's original /add command message if encoded
    const userMsgMatch = data.match(/:umid:(\d+)$/);
    if (userMsgMatch) {
      const userMsgId = parseInt(userMsgMatch[1], 10);
      if (Number.isFinite(userMsgId)) {
        await deleteMessage(botToken, chatId, userMsgId).catch(() => {});
      }
    }
    await answerTelegramCallbackQuery(
      botToken,
      callback.id,
      t("telegram.cancelled"),
    );
  } else if (data.startsWith("mood:")) {
    // v1.19.0 — log a mood entry 1–5 from a MOOD_REMINDER prompt tap.
    // The score is the ONLY accepted value; the userId is resolved from
    // the linked chat above, never from the payload. Confirmation is a
    // calm callback toast — no chat echo (restraint).
    const score = parseInt(data.slice("mood:".length).trim(), 10);
    if (!Number.isInteger(score) || score < 1 || score > 5) {
      await answerTelegramCallbackQuery(
        botToken,
        callback.id,
        t("telegram.errorInvalidAction"),
      );
      return;
    }

    const msgId = messageId ?? "na";
    // Stable per-tap dedup id (Telegram redelivers non-200 updates). The
    // mood-create helper upserts on `(userId, source, externalId)`.
    const externalId = `telegram:mood:${chatId}:${msgId}:${score}`.slice(
      0,
      120,
    );

    const moodResult = await logTelegramMood({
      userId: user.id,
      score,
      tz: user.timezone,
      externalId,
    });

    await answerTelegramCallbackQuery(
      botToken,
      callback.id,
      t("telegram.moodLogged", { score: String(score) }),
    );
    // Delete the prompt immediately on a tap; the unanswered-prompt
    // scheduled deletion (written at send time) is then a harmless no-op.
    if (messageId) {
      await deleteMessage(botToken, chatId, messageId);
    }

    // Offer an optional note via force_reply. The reply (when it arrives)
    // is correlated back to this mood entry through TelegramPromptContext.
    const notePrompt = await sendTelegramMessage(
      botToken,
      chatId,
      t("telegram.moodNotePrompt"),
      {
        replyMarkup: {
          force_reply: true,
          input_field_placeholder: t("telegram.buttonMoodNote"),
        },
      },
    );
    if (notePrompt.ok && notePrompt.messageId) {
      try {
        await prisma.telegramPromptContext.create({
          data: {
            userId: user.id,
            chatId,
            promptMsgId: notePrompt.messageId,
            kind: "mood_note",
            refId: moodResult.moodEntryId,
            // Force-reply context lifespan: the same ~30-min window as the
            // deletion sweep. A reply after this is treated as expired.
            expiresAt: new Date(Date.now() + 30 * 60 * 1000),
          },
        });
      } catch {
        // Best-effort — without the context row the note simply can't bind.
      }
      // The note prompt itself self-cleans on the ~30-min sweep whether or
      // not the user replies.
      await scheduleAutoDelete(user.id, chatId, [notePrompt.messageId]);
    }
  } else if (data.startsWith("mood_later")) {
    // v1.19.0 — restrained "remind me later" for the mood nudge. Clears
    // today's dispatch ledger so the next cron tick (inside the user's
    // reminder-hour window) re-fires the prompt, mirroring how the
    // medication snooze lets the tick re-remind. The prompt is deleted now.
    const tz = user.timezone || DEFAULT_TIMEZONE;
    const parts = wallClockInTz(new Date(), tz);
    const localDate = `${parts.year.toString().padStart(4, "0")}-${parts.month
      .toString()
      .padStart(2, "0")}-${parts.day.toString().padStart(2, "0")}`;
    try {
      await prisma.moodReminderDispatch.deleteMany({
        where: { userId: user.id, date: localDate },
      });
    } catch {
      // Best-effort — a failure just means the day's nudge isn't re-armed.
    }
    await answerTelegramCallbackQuery(
      botToken,
      callback.id,
      t("telegram.remindLater", { duration: t("telegram.snoozeOneHour") }),
    );
    if (messageId) {
      await deleteMessage(botToken, chatId, messageId);
    }
  } else if (data.startsWith("measure_done:")) {
    // v1.19.0 — mark a Vorsorge/measurement reminder done; satisfy the
    // cadence via the shared primitive.
    const reminderId = data.slice("measure_done:".length).trim();
    // An appointment reminder is not addressable here, the same refusal the
    // by-id HTTP family makes: it belongs to a visit, is managed through the
    // visit routes, and sits in a different sharing domain. The lookup answers
    // "not found" rather than acting on it — satisfying one would mark an
    // appointment attended from a chat button, and postponing one would move a
    // date the visit record still believes it owns.
    const reminder = await prisma.measurementReminder.findFirst({
      where: {
        id: reminderId,
        userId: user.id,
        deletedAt: null,
        origin: { not: "ENCOUNTER" },
      },
      select: {
        ...SATISFIABLE_REMINDER_SELECT,
        // v1.19.2 — the target metric; drives the optional numeric capture.
        measurementType: true,
      },
    });
    if (!reminder) {
      await answerTelegramCallbackQuery(
        botToken,
        callback.id,
        t("telegram.measurementNotFound"),
      );
      return;
    }
    const tz = user.timezone || DEFAULT_TIMEZONE;
    await satisfyReminder(prisma, reminder, tz, new Date(), "telegram");
    await answerTelegramCallbackQuery(
      botToken,
      callback.id,
      t("telegram.measurementDone"),
    );
    if (messageId) {
      await deleteMessage(botToken, chatId, messageId);
    }

    // v1.19.2 — optional numeric value capture. When the reminder names a
    // single-value metric (BP and free-text Vorsorge are excluded), offer a
    // force-reply prompt; a numeric reply is captured as a Measurement
    // (source=TELEGRAM) in `handleTextMessage`. The reply binds to THIS
    // reminder + user through a TelegramPromptContext keyed on the prompt
    // message id, the SAME strict chat/message binding the mood-note path
    // uses — the userId is never read from the inbound payload. Optional and
    // self-cleaning: ignoring the prompt leaves the cadence already
    // satisfied, and the prompt is swept on the ~30-min auto-delete.
    if (isTelegramCapturableType(reminder.measurementType)) {
      const valuePrompt = await sendTelegramMessage(
        botToken,
        chatId,
        t("telegram.measureValuePrompt"),
        {
          replyMarkup: {
            force_reply: true,
            input_field_placeholder: t("telegram.buttonMeasureValue"),
          },
        },
      );
      if (valuePrompt.ok && valuePrompt.messageId) {
        try {
          await prisma.telegramPromptContext.create({
            data: {
              userId: user.id,
              chatId,
              promptMsgId: valuePrompt.messageId,
              kind: "measure_value",
              refId: reminder.id,
              // Same ~30-min window as the deletion sweep; a later reply is
              // treated as expired.
              expiresAt: new Date(Date.now() + 30 * 60 * 1000),
            },
          });
        } catch {
          // Best-effort — without the context row the value simply can't bind.
        }
        await scheduleAutoDelete(user.id, chatId, [valuePrompt.messageId]);
      }
    }
  } else if (data.startsWith("measure_later:")) {
    // v1.19.0 — postpone a measurement reminder by N minutes (one-shot
    // nudge). Pushes `nextDueAt` forward; the cron re-fires once due AND in
    // the user's notify-hour window. Mirrors the medication snooze.
    const parts = data.split(":");
    const reminderId = parts[1];
    const minutes = parseInt(parts[2] ?? "180", 10);
    if (!reminderId || !Number.isFinite(minutes)) {
      await answerTelegramCallbackQuery(
        botToken,
        callback.id,
        t("telegram.errorInvalidAction"),
      );
      return;
    }
    // An appointment reminder is not addressable here, the same refusal the
    // by-id HTTP family makes: it belongs to a visit, is managed through the
    // visit routes, and sits in a different sharing domain. The lookup answers
    // "not found" rather than acting on it — satisfying one would mark an
    // appointment attended from a chat button, and postponing one would move a
    // date the visit record still believes it owns.
    const reminder = await prisma.measurementReminder.findFirst({
      where: {
        id: reminderId,
        userId: user.id,
        deletedAt: null,
        origin: { not: "ENCOUNTER" },
      },
      select: { id: true },
    });
    if (!reminder) {
      await answerTelegramCallbackQuery(
        botToken,
        callback.id,
        t("telegram.measurementNotFound"),
      );
      return;
    }
    await prisma.measurementReminder.update({
      where: { id: reminder.id },
      data: { nextDueAt: new Date(Date.now() + minutes * 60000) },
    });
    const duration =
      minutes <= 60
        ? t("telegram.snoozeOneHour")
        : t("telegram.snoozeThreeHours");
    await answerTelegramCallbackQuery(
      botToken,
      callback.id,
      t("telegram.remindLater", { duration }),
    );
    if (messageId) {
      await deleteMessage(botToken, chatId, messageId);
    }
  } else {
    await answerTelegramCallbackQuery(
      botToken,
      callback.id,
      t("telegram.errorUnknownAction"),
    );
  }
}

export async function handleTextMessage(update: TelegramUpdate) {
  const message = update.message;
  const text = message?.text?.trim();
  const chatId = toChatId(message?.chat?.id);
  if (!text || !chatId) return;

  const user = await findTelegramUser(chatId);
  if (!user?.telegramBotToken) return;
  const botToken = decrypt(user.telegramBotToken);
  const locale = resolveBotLocale(user.locale);
  const { t } = getServerTranslator(locale);

  // ── Button menu: slash commands and reply-keyboard labels ─────────────
  // Both surfaces land in the same renderer, so the menu is reachable by
  // tapping a label or typing `/today`. A section reply is a NEW message (the
  // buttons inside it then edit that message); `/start` additionally installs
  // the persistent reply keyboard, which is the only surface that can put it
  // under the input field.
  const slash = /^\/[a-z]+/i.exec(text)?.[0].toLowerCase();
  const commandMsgId = message?.message_id;

  // Local fork — `/digest` posts the evening digest on demand (the same
  // message the 23:00 tick sends), so the household can test it or ask for
  // the day's leftovers early.
  if (slash === "/digest") {
    const outcome = await sendEveningDigest(
      {
        id: user.id,
        telegramChatId: chatId,
        telegramBotToken: user.telegramBotToken,
        timezone: user.timezone,
        locale: user.locale,
      },
      { force: true },
    );
    const note =
      outcome.status === "no-pending"
        ? "✅ На сегодня всё отмечено."
        : outcome.status === "sent"
          ? `🌙 Отправил итог дня (не отмечено: ${outcome.pending}).`
          : "Не смог собрать итог дня.";
    const resp = await sendTelegramMessage(botToken, chatId, note);
    const toDelete = [commandMsgId, resp.messageId].filter(
      (id): id is number => id != null,
    );
    if (toDelete.length > 0) {
      await scheduleAutoDelete(user.id, chatId, toDelete);
    }
    return;
  }

  const menuSection =
    (slash ? SLASH_MENU[slash] : undefined) ?? resolveMenuText(text, locale);
  if (menuSection) {
    if (slash === "/start") {
      const view = await renderMenuSection("main", user, locale);
      const intro = await sendTelegramMessage(botToken, chatId, t("telegram.startIntro"), {
        parseMode: "HTML",
        replyMarkup: replyKeyboardFor(locale),
      });
      const menu = await sendTelegramMessage(botToken, chatId, view.text, {
        parseMode: "HTML",
        replyMarkup: view.keyboard,
      });
      // Local fork — a menu is a way in, not a wall of dead screens: the
      // command, the intro and the menu all self-clean in ~30 minutes.
      await scheduleAutoDelete(
        user.id,
        chatId,
        [commandMsgId, intro.messageId, menu.messageId].filter(
          (id): id is number => id != null,
        ),
      );
      return;
    }
    const view = await renderMenuSection(menuSection, user, locale);
    const resp = await sendTelegramMessage(botToken, chatId, view.text, {
      parseMode: "HTML",
      replyMarkup: view.keyboard,
    });
    await scheduleAutoDelete(
      user.id,
      chatId,
      [commandMsgId, resp.messageId].filter((id): id is number => id != null),
    );
    return;
  }

  // v1.19.0 — force-reply note capture. When this message replies to a
  // tracked mood-note prompt, attach the text to the just-logged mood entry
  // and clean up both messages. The context row is keyed on
  // `(chatId, promptMsgId)` and scoped to THIS user, so a reply can only
  // ever attach to that user's own entry.
  const replyToId = message?.reply_to_message?.message_id;
  if (replyToId !== undefined) {
    const context = await prisma.telegramPromptContext.findUnique({
      where: {
        chatId_promptMsgId: { chatId, promptMsgId: replyToId },
      },
      select: {
        id: true,
        userId: true,
        kind: true,
        refId: true,
        expiresAt: true,
      },
    });
    if (
      context &&
      context.userId === user.id &&
      (context.kind === "mood_note" || context.kind === "measure_value")
    ) {
      // The delete IS the replay guard: consuming the context row is what
      // stops a redelivered reply from being applied to the entry twice. Make
      // it authoritative — if the delete fails for any reason OTHER than the
      // row already being gone (P2025), do NOT apply the reply; abort and let
      // Telegram redeliver against a still-present row. P2025 means the row
      // was already consumed, which is the guard succeeding, so proceed.
      try {
        await prisma.telegramPromptContext.delete({
          where: { id: context.id },
        });
      } catch (err) {
        if (!isP2025(err)) return;
      }
      const userMsgId = message?.message_id;
      if (context.expiresAt.getTime() < Date.now()) {
        const resp = await sendTelegramMessage(
          botToken,
          chatId,
          context.kind === "measure_value"
            ? t("telegram.measureValueExpired")
            : t("telegram.moodNoteExpired"),
        );
        const toDelete = [userMsgId, replyToId, resp.messageId].filter(
          (id): id is number => id != null,
        );
        if (toDelete.length > 0) {
          await scheduleAutoDelete(user.id, chatId, toDelete);
        }
        return;
      }

      if (context.kind === "measure_value") {
        // v1.19.2 — numeric value capture for a measurement reminder. The
        // reminder named on the context row carries the expected metric; the
        // userId is the chat-resolved one (never the payload). A non-numeric
        // / out-of-range reply gets a calm hint, not a write. The reply, the
        // prompt, and the confirmation all self-clean on the ~30-min sweep.
        const reminder = await prisma.measurementReminder.findFirst({
          where: { id: context.refId, userId: user.id, deletedAt: null },
          select: { measurementType: true },
        });
        let confirmation: string;
        if (!isTelegramCapturableType(reminder?.measurementType)) {
          confirmation = t("telegram.measurementNotFound");
        } else {
          const externalId = `telegram:measure:${chatId}:${replyToId}`.slice(
            0,
            120,
          );
          const result = await logTelegramMeasurement({
            userId: user.id,
            type: reminder.measurementType,
            rawText: text,
            tz: user.timezone,
            externalId,
          });
          confirmation =
            result.status === "ok"
              ? t("telegram.measureValueSaved")
              : result.status === "out_of_range"
                ? t("telegram.measureValueOutOfRange")
                : t("telegram.measureValueInvalid");
        }
        const resp = await sendTelegramMessage(botToken, chatId, confirmation);
        const toDelete = [userMsgId, replyToId, resp.messageId].filter(
          (id): id is number => id != null,
        );
        if (toDelete.length > 0) {
          await scheduleAutoDelete(user.id, chatId, toDelete);
        }
        return;
      }

      const attached = await attachTelegramMoodNote({
        userId: user.id,
        moodEntryId: context.refId,
        note: text,
      });
      const resp = await sendTelegramMessage(
        botToken,
        chatId,
        attached
          ? t("telegram.moodNoteSaved")
          : t("telegram.errorInvalidAction"),
      );
      // Self-clean the note, the prompt, and the confirmation in ~30 min.
      const toDelete = [userMsgId, replyToId, resp.messageId].filter(
        (id): id is number => id != null,
      );
      if (toDelete.length > 0) {
        await scheduleAutoDelete(user.id, chatId, toDelete);
      }
      return;
    }
  }

  // Help / start. The slash commands are locale-independent by construction and
  // are what `telegram.helpBody` documents in every bundle. The BARE word is an
  // undocumented convenience that used to know English and German only, so a
  // French user typing "aide" got silence — the handler falls through to the
  // intake keyword and returns without a reply.
  if (
    /^\/help\b/i.test(text) ||
    /^\/start\b/i.test(text) ||
    isBareCommandWord(text, HELP_WORDS)
  ) {
    const userMsgId = message?.message_id;
    const resp = await sendTelegramMessage(
      botToken,
      chatId,
      `${t("telegram.helpHeader")}\n\n${t("telegram.helpBody")}`,
    );
    const toDelete = [userMsgId, resp.messageId].filter(
      (id): id is number => id != null,
    );
    if (toDelete.length > 0) {
      await scheduleAutoDelete(user.id, chatId, toDelete);
    }
    return;
  }

  if (/^\/add\b/i.test(text)) {
    const userMsgId = message?.message_id;
    const meds = await listTelegramDoseMedications(user.id, user.timezone);

    if (meds.length === 0) {
      const resp = await sendTelegramMessage(
        botToken,
        chatId,
        t("telegram.noActiveMedications"),
      );
      const toDelete = [userMsgId, resp.messageId].filter(
        (id): id is number => id != null,
      );
      if (toDelete.length > 0) {
        await scheduleAutoDelete(user.id, chatId, toDelete);
      }
      return;
    }

    if (meds.length === 1) {
      const idempotencyKey =
        `telegram:add:${update.update_id}:${meds[0].id}`.slice(0, 128);
      const result = await markMedicationTaken(
        user.id,
        meds[0].id,
        idempotencyKey,
        locale,
        user.timezone,
      );
      const resp = await sendTelegramMessage(
        botToken,
        chatId,
        result.ok
          ? `${escapeHtml(result.message)}`
          : `${escapeHtml(result.message)}`,
      );
      const toDelete = [userMsgId, resp.messageId].filter(
        (id): id is number => id != null,
      );
      if (toDelete.length > 0) {
        await scheduleAutoDelete(user.id, chatId, toDelete);
      }
      return;
    }

    // Encode user's message ID in callback data so cancel/add can delete it
    const umidSuffix = userMsgId ? `:umid:${userMsgId}` : "";
    const keyboard = {
      inline_keyboard: [
        ...meds.map((med) => [
          {
            text: `${med.name} (${med.dose})`,
            callback_data: `add:${med.id}${umidSuffix}`,
          },
        ]),
        [
          {
            text: t("telegram.cancelButton"),
            callback_data: `cancel_add${umidSuffix}`,
          },
        ],
      ],
    };
    const resp = await sendTelegramMessage(
      botToken,
      chatId,
      t("telegram.whichMedication"),
      { parseMode: "HTML", replyMarkup: keyboard },
    );
    // Fallback auto-delete if user never interacts with the selection
    const toDelete = [userMsgId, resp.messageId].filter(
      (id): id is number => id != null,
    );
    if (toDelete.length > 0) {
      await scheduleAutoDelete(user.id, chatId, toDelete);
    }
    return;
  }

  // Greeting responses (kept locale-independent)
  if (isBareCommandWord(text, GREETING_WORDS)) {
    const userMsgId = message?.message_id;
    const reply = text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
    const resp = await sendTelegramMessage(botToken, chatId, `${reply}! 👋`);
    const toDelete = [userMsgId, resp.messageId].filter(
      (id): id is number => id != null,
    );
    if (toDelete.length > 0) {
      await scheduleAutoDelete(user.id, chatId, toDelete);
    }
    return;
  }

  // Accept "genommen <name>" (DE), "taken <name>" (EN) and the Russian the
  // household actually types ("принял метформин", "выпила таблетку") —
  // regardless of the user's UI locale, for backwards compatibility.
  const intakeKeyword = /^(?:genommen|taken|принял[аи]?|выпил[аи]?)(?=\s|$)/i;
  if (!intakeKeyword.test(text)) {
    // Local fork — free text is not a dead end any more: anything that is not
    // one of the bot's own keywords goes to the Coach agent, which answers
    // from the actual record and can talk back in plain language.
    replyWithAgent({
      userId: user.id,
      chatId,
      botToken,
      locale,
      text,
    });
    return;
  }

  const userMsgId = message?.message_id;
  const nameInput = text.replace(intakeKeyword, "").trim();

  let medicationId: string | null = null;
  if (nameInput) {
    // Exact name first, then a folded containment match so "принял метформин"
    // finds "Метформин" and "принял триттико" finds "Триттико (тразодон)".
    const candidates = await prisma.medication.findMany({
      where: {
        userId: user.id,
        active: true,
        ...TRACKED_INTAKE_WHERE,
      },
      select: { id: true, name: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    const folded = foldForMatch(nameInput);
    const exact = candidates.find(
      (med) => med.name.toLowerCase() === nameInput.toLowerCase(),
    );
    const partial =
      folded === ""
        ? undefined
        : candidates.find((med) => {
            const name = foldForMatch(med.name);
            return name.includes(folded) || folded.includes(name);
          });
    medicationId = exact?.id ?? partial?.id ?? null;
  } else {
    const meds = await listTelegramDoseMedications(user.id, user.timezone);
    if (meds.length === 1) {
      medicationId = meds[0].id;
    } else {
      const resp = await sendTelegramMessage(
        botToken,
        chatId,
        t("telegram.askMedicationName"),
      );
      const toDelete = [userMsgId, resp.messageId].filter(
        (id): id is number => id != null,
      );
      if (toDelete.length > 0) {
        await scheduleAutoDelete(user.id, chatId, toDelete);
      }
      return;
    }
  }

  if (!medicationId) {
    const resp = await sendTelegramMessage(
      botToken,
      chatId,
      t("telegram.medicationNotFoundExact"),
    );
    const toDelete = [userMsgId, resp.messageId].filter(
      (id): id is number => id != null,
    );
    if (toDelete.length > 0) {
      await scheduleAutoDelete(user.id, chatId, toDelete);
    }
    return;
  }

  const idempotencyKey =
    `telegram:text:${update.update_id}:${medicationId}`.slice(0, 128);
  const result = await markMedicationTaken(
    user.id,
    medicationId,
    idempotencyKey,
    locale,
    user.timezone,
  );
  const resp = await sendTelegramMessage(
    botToken,
    chatId,
    result.ok
      ? `✅ ${escapeHtml(result.message)}`
      : `⚠️ ${escapeHtml(result.message)}`,
  );
  const toDelete = [userMsgId, resp.messageId].filter(
    (id): id is number => id != null,
  );
  if (toDelete.length > 0) {
    await scheduleAutoDelete(user.id, chatId, toDelete);
  }
}
