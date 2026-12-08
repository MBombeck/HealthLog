/**
 * v1.19.0 — shared self-clean scheduling for the Telegram bot.
 *
 * The interactive mood + measurement flows ride the existing
 * `TelegramScheduledDeletion` table + the ~15-min pg-boss sweep
 * (`cleanupScheduledTelegramDeletions`). This helper centralises the
 * "schedule these message ids for deletion in ~30 minutes" write so the
 * webhook (free-text replies) and the sender (unanswered prompts) agree on
 * the window. The sweep deletes the bot's own prompt AND, where its id was
 * captured, the user's reply — both within Telegram's 48-hour window.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultPrisma } from "@/lib/db";
import { envOr } from "@/lib/env";

/**
 * Auto-delete delay for interactive-flow prompts + answers. ~30 minutes
 * keeps the chat clean and unbiased while staying well inside Telegram's
 * 48-hour deletion ceiling. The sweep ticks every ~15 min, so real
 * deletion lands at 30–45 min — invisible slack, no dedicated queue.
 */
export const TELEGRAM_AUTO_DELETE_DELAY_MS = 30 * 60 * 1000;

/**
 * Schedule one or more Telegram message ids for best-effort deletion after
 * `TELEGRAM_AUTO_DELETE_DELAY_MS`. Best-effort: a write failure must never
 * break the inbound/outbound flow it rides on.
 */
export async function scheduleTelegramAutoDelete(
  userId: string,
  chatId: string,
  messageIds: number[],
  client: PrismaClient | Prisma.TransactionClient = defaultPrisma,
): Promise<void> {
  const ids = messageIds.filter((id): id is number => Number.isFinite(id));
  if (ids.length === 0) return;
  const deleteAfter = new Date(Date.now() + TELEGRAM_AUTO_DELETE_DELAY_MS);
  await writeScheduledDeletions(userId, chatId, ids, deleteAfter, client);
}

/**
 * Local fork — the same row write, at an ABSOLUTE instant instead of a fixed
 * delay. Used by the reminders and the evening digest, which must be gone by
 * the household's overnight sweep (01:00 local) rather than "an hour after
 * they were sent".
 */
export async function scheduleTelegramAutoDeleteAt(
  userId: string,
  chatId: string,
  messageIds: number[],
  deleteAfter: Date,
  client: PrismaClient | Prisma.TransactionClient = defaultPrisma,
): Promise<void> {
  const ids = messageIds.filter((id): id is number => Number.isFinite(id));
  if (ids.length === 0) return;
  await writeScheduledDeletions(userId, chatId, ids, deleteAfter, client);
}

async function writeScheduledDeletions(
  userId: string,
  chatId: string,
  ids: number[],
  deleteAfter: Date,
  client: PrismaClient | Prisma.TransactionClient,
): Promise<void> {
  try {
    await client.telegramScheduledDeletion.createMany({
      data: ids.map((messageId) => ({
        userId,
        chatId,
        messageId,
        deleteAfter,
      })),
    });
  } catch {
    // Best-effort — the message simply lingers until the next send re-cleans.
  }
}

/** The hour (local) at which the bot's leftovers are swept. Default 01:00. */
function cleanupHour(): number {
  const raw = Number(envOr("TELEGRAM_CLEANUP_HOUR", "1"));
  return Number.isInteger(raw) && raw >= 0 && raw <= 23 ? raw : 1;
}

/** Wall-clock fields of `at` as seen in `timeZone`. */
function localFields(
  at: Date,
  timeZone: string,
): { year: number; month: number; day: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
  }).formatToParts(at);
  const pick = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value ?? "0");
  return {
    year: pick("year"),
    month: pick("month"),
    day: pick("day"),
    hour: pick("hour") % 24,
  };
}

/** The zone's offset from UTC at `at`, in minutes (positive east of UTC). */
function zoneOffsetMinutes(at: Date, timeZone: string): number {
  const fields = localFields(at, timeZone);
  const asUtc = Date.UTC(
    fields.year,
    fields.month - 1,
    fields.day,
    fields.hour,
    0,
    0,
  );
  const truncated = new Date(
    Date.UTC(
      at.getUTCFullYear(),
      at.getUTCMonth(),
      at.getUTCDate(),
      at.getUTCHours(),
      0,
      0,
    ),
  );
  return (asUtc - truncated.getTime()) / 60_000;
}

/**
 * The next occurrence of the cleanup hour in the user's zone, strictly after
 * `from`. A reminder sent at 22:00 and one sent at 23:59 both expire at the
 * following 01:00 local.
 */
export function nextCleanupInstant(
  timeZone: string | null | undefined,
  from: Date = new Date(),
): Date {
  const tz = timeZone && timeZone.trim() !== "" ? timeZone : "UTC";
  const hour = cleanupHour();
  const now = localFields(from, tz);
  const offsetToday = zoneOffsetMinutes(from, tz);
  // The next local occurrence: today if the hour is still ahead, else tomorrow.
  const dayShift = now.hour < hour ? 0 : 1;
  const naive = Date.UTC(
    now.year,
    now.month - 1,
    now.day + dayShift,
    hour,
    0,
    0,
  );
  const candidate = new Date(naive - offsetToday * 60_000);
  // A DST switch between now and the target can move the wall clock by an
  // hour; re-derive the offset at the candidate so the sweep still lands on
  // the intended local hour.
  const offsetAtCandidate = zoneOffsetMinutes(candidate, tz);
  return offsetAtCandidate === offsetToday
    ? candidate
    : new Date(naive - offsetAtCandidate * 60_000);
}
