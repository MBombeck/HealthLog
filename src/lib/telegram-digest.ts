/**
 * Evening digest (local fork).
 *
 * At 23:00 local the bot posts ONE message that names whatever the day still
 * has unanswered ("сегодня принято всё?"), with a button that records the lot
 * in one tap for the case the household simply forgot to press anything during
 * a busy day — the pills were taken, only the logging was not.
 *
 * The message lives until 01:00 local (the overnight sweep), so it is still
 * there for a late "yes, I did" without being re-sent every quarter of an
 * hour: the send is claimed once per local day through `notification_events`,
 * the same ledger the reminder tick dedups against.
 */
import { activeAccount } from "@/lib/account-deletion/active-account";
import { invalidateUserMedications } from "@/lib/cache/invalidate";
import { decrypt } from "@/lib/crypto";
import { prisma } from "@/lib/db";
import { getEvent } from "@/lib/logging/context";
import { refreshDoseSlot } from "@/lib/medications/dose-day-refresh";
import { consumeForIntake } from "@/lib/medications/inventory/consumption";
import { applyCanonicalSlotWrite } from "@/lib/medications/scheduling/slot-upsert";
import { afterDoseChange } from "@/lib/medications/after-dose-change";
import { claimNotificationEvent } from "@/lib/notifications/reminder-dedup";
import { deleteMessage, sendTelegramMessage } from "@/lib/telegram";
import { userDayKey } from "@/lib/tz/format";
import {
  nextCleanupInstant,
  scheduleTelegramAutoDeleteAt,
} from "@/lib/telegram-cleanup";
import { todaySlots, type TodaySlot } from "@/lib/telegram-bot-menu";
import { getUserTodayBounds, localHmAsUtc } from "@/lib/tz/local-day";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { envOr } from "@/lib/env";

/** Local hour the digest goes out. Default 23:00. */
function digestHour(): number {
  const raw = Number(envOr("TELEGRAM_DIGEST_HOUR", "23"));
  return Number.isInteger(raw) && raw >= 0 && raw <= 23 ? raw : 23;
}

/** Local hour after which the digest counts as stale (never sent). */
function digestDeadHour(): number {
  const raw = Number(envOr("TELEGRAM_DIGEST_DEAD_HOUR", "1"));
  return Number.isInteger(raw) && raw >= 0 && raw <= 23 ? raw : 1;
}

function localHour(now: Date, tz: string): number {
  return (
    Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: tz,
        hour: "2-digit",
        hour12: false,
      }).format(now),
    ) % 24
  );
}

/** `YYYY-MM-DD` of `now` in `tz`. */
export function localDateString(now: Date, tz: string): string {
  // The shared day-key formatter owns the numeric spelling; the digest only
  // asks it for the account-local day of an instant.
  return userDayKey(now, tz);
}

function ddmm(dateStr: string): string {
  const [, month, day] = dateStr.split("-");
  return `${day}.${month}`;
}

function hhmm(at: Date, tz: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(at);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Open (unanswered) slots of the day, in schedule order. */
function openSlots(slots: TodaySlot[]): TodaySlot[] {
  return slots
    .filter((slot) => !slot.unscheduled)
    .filter((slot) => slot.status === "PENDING" || slot.status === "MISSED");
}

export interface DigestUser {
  id: string;
  telegramChatId: string | null;
  telegramBotToken: string | null;
  timezone: string | null;
  locale: string | null;
}

export interface DigestOutcome {
  status: "sent" | "no-pending" | "already-sent" | "unreachable";
  pending: number;
}

/**
 * Build and send the digest for one account. `force` skips the once-per-day
 * claim (the manual `/digest` command); the scheduled path always claims.
 */
export async function sendEveningDigest(
  user: DigestUser,
  options: { now?: Date; force?: boolean } = {},
): Promise<DigestOutcome> {
  const now = options.now ?? new Date();
  const chatId = user.telegramChatId;
  if (!chatId || !user.telegramBotToken)
    return { status: "unreachable", pending: 0 };

  const tz = user.timezone || DEFAULT_TIMEZONE;
  const dateStr = localDateString(now, tz);

  const slots = await todaySlots(user.id, tz);
  const pending = openSlots(slots);
  console.warn(
    `REMINDER_DEBUG digest-slots user=${user.id} slots=${slots.length} pending=${pending.length} statuses=${slots.map((slot) => `${slot.name}:${slot.status}${slot.unscheduled ? ":unscheduled" : ""}`).join(",")}`,
  );
  if (pending.length === 0) return { status: "no-pending", pending: 0 };

  if (!options.force) {
    const claimed = await claimNotificationEvent(prisma, {
      recordUserId: user.id,
      eventType: "MEDICATION_DIGEST",
      dedupKey: `digest:${dateStr}`,
      since: new Date(now.getTime() - 24 * 60 * 60 * 1000),
    });
    if (!claimed) return { status: "already-sent", pending: pending.length };
  }

  const total = slots.filter((slot) => !slot.unscheduled).length;
  const lines = pending.map(
    (slot) =>
      `• <b>${escapeHtml(slot.name)}</b> — ${hhmm(slot.at, tz)} (${escapeHtml(slot.dose)})`,
  );
  const answered = total - pending.length;
  const text = [
    `🌙 Итог дня · ${ddmm(dateStr)}`,
    `Отмечено ${answered} из ${total}. Не отмечено:`,
    "",
    ...lines,
    "",
    "Если приняли, но не отмечали — нажмите кнопку, время проставится по расписанию.",
  ].join("\n");

  const rows: { text: string; callback_data: string }[][] = [
    [{ text: "✅ Сегодня принято всё", callback_data: `dall:${dateStr}` }],
  ];
  for (const slot of pending) {
    rows.push([
      {
        text: `💊 ${slot.name.slice(0, 24)} ${hhmm(slot.at, tz)}`,
        callback_data: `dmed:${dateStr}:${slot.medicationId}:${hhmm(slot.at, tz)}`,
      },
    ]);
  }

  const result = await sendTelegramMessage(
    decrypt(user.telegramBotToken),
    chatId,
    text,
    { parseMode: "HTML", replyMarkup: { inline_keyboard: rows } },
  );

  if (result.ok && result.messageId) {
    await scheduleTelegramAutoDeleteAt(
      user.id,
      chatId,
      [result.messageId],
      nextCleanupInstant(tz, now),
    );
    getEvent()?.addMeta("telegram_digest", `${dateStr}:${pending.length}`);
  }

  return {
    status: result.ok ? "sent" : "unreachable",
    pending: pending.length,
  };
}

/**
 * The tick's entry point: every account whose local clock just reached the
 * digest hour gets its digest. Runs from the 15-minute medication tick, so a
 * 23:00 digest lands at 23:00–23:14 — inside the window in which the message
 * is still useful.
 */
export async function maybeSendEveningDigest(
  now: Date = new Date(),
): Promise<void> {
  const hour = digestHour();
  const dead = digestDeadHour();
  if (dead === hour) return;

  const users = await prisma.user.findMany({
    where: activeAccount({
      telegramEnabled: true,
      telegramChatId: { not: null },
      telegramBotToken: { not: null },
    }),
    select: {
      id: true,
      telegramChatId: true,
      telegramBotToken: true,
      timezone: true,
      locale: true,
    },
  });

  for (const user of users) {
    const tz = user.timezone || DEFAULT_TIMEZONE;
    if (localHour(now, tz) !== hour) continue;
    console.warn(
      `REMINDER_DEBUG digest hour=${digestHour()} tz=${tz} localHour=${localHour(now, tz)} user=${user.id}`,
    );
    try {
      await sendEveningDigest(user, { now });
    } catch (err) {
      getEvent()?.addWarning(`telegram-digest failed: ${err}`);
    }
  }
}

/** The instant of `HH:mm` on the local `YYYY-MM-DD` date, in `tz`. */
export function slotInstantForDate(
  dateStr: string,
  timeOfDay: string,
  tz: string,
): Date | null {
  const [year, month, day] = dateStr.split("-").map(Number);
  const [hour, minute] = timeOfDay.split(":").map(Number);
  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day) ||
    !Number.isFinite(hour) ||
    !Number.isFinite(minute)
  ) {
    return null;
  }
  // Midday UTC of that date reads back as the same calendar date in every
  // zone the app ships for, so `localHmAsUtc` anchors on the right day.
  const anchor = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  return localHmAsUtc(anchor, tz, hour, minute);
}

export interface DoseToMark {
  medicationId: string;
  at: Date;
}

/**
 * Record the given doses as taken, converged onto their canonical slot rows so
 * compliance credits the day rather than an ad-hoc timestamp.
 */
export async function markDosesTaken(input: {
  userId: string;
  tz: string | null;
  doses: DoseToMark[];
}): Promise<{ marked: number; names: string[] }> {
  const tz = input.tz || DEFAULT_TIMEZONE;
  const takenAt = new Date();
  const names: string[] = [];
  let marked = 0;

  for (const dose of input.doses) {
    try {
      const written = await prisma.$transaction(async (tx) => {
        const applied = await applyCanonicalSlotWrite({
          client: tx,
          userId: input.userId,
          medicationId: dose.medicationId,
          canonicalSlot: dose.at,
          takenAt,
          skipped: false,
          isExplicitTaken: true,
          isExplicitSkip: false,
          idempotencyKey:
            `telegram:digest:${dose.medicationId}:${dose.at.toISOString()}`.slice(
              0,
              128,
            ),
          createSource: "REMINDER",
          attributionSource: "AUTO",
        });
        await tx.medication.update({
          where: { id: dose.medicationId },
          data: { snoozedUntil: null },
        });
        return applied;
      });

      afterDoseChange({
        userId: input.userId,
        scope: "intakes",
        recorded: {
          medicationId: dose.medicationId,
          intakeId: written.row.id,
          slotInstant: written.row.scheduledFor,
          outcome: "taken",
          takenAt,
          takenVia: "TELEGRAM",
        },
      });
      if (written.consumedTransition) {
        await consumeForIntake({
          client: prisma,
          userId: input.userId,
          medicationId: dose.medicationId,
          eventId: written.row.id,
          intakeAt: takenAt,
        });
      }
      await refreshDoseSlot({
        userId: input.userId,
        medicationId: dose.medicationId,
        scheduledFor: written.row.scheduledFor,
        tz,
      });
      const med = await prisma.medication.findUnique({
        where: { id: dose.medicationId },
        select: { name: true },
      });
      if (med?.name && !names.includes(med.name)) names.push(med.name);
      marked += 1;
    } catch (err) {
      getEvent()?.addWarning(
        `telegram-digest mark failed (${dose.medicationId}): ${err}`,
      );
    }
  }

  if (marked > 0) invalidateUserMedications(input.userId, { evict: true });
  return { marked, names };
}

/**
 * The doses a digest answer covers: every reminder the bot posted for that
 * local date. This is the same set the digest listed, and it survives the
 * midnight boundary (a tap at 00:40 still answers yesterday's doses).
 */
export async function dosesNaggedOn(
  userId: string,
  dateStr: string,
  tz: string,
  filter?: { medicationId?: string; timeOfDay?: string },
): Promise<DoseToMark[]> {
  const rows = await prisma.telegramReminderMessage.findMany({
    where: {
      recipientUserId: userId,
      date: dateStr,
      ...(filter?.medicationId ? { medicationId: filter.medicationId } : {}),
      ...(filter?.timeOfDay ? { timeOfDay: filter.timeOfDay } : {}),
    },
    select: { medicationId: true, timeOfDay: true },
  });

  const doses: DoseToMark[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const at = slotInstantForDate(dateStr, row.timeOfDay, tz);
    if (!at) continue;
    const key = `${row.medicationId}|${at.toISOString()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    doses.push({ medicationId: row.medicationId, at });
  }
  return doses;
}

/** Best-effort removal of the digest message once it has been answered. */
export async function deleteDigestMessage(
  botToken: string,
  chatId: string,
  messageId: number | undefined,
): Promise<void> {
  if (messageId === undefined) return;
  try {
    await deleteMessage(botToken, chatId, messageId);
  } catch {
    // The 01:00 sweep cleans it up anyway.
  }
}
