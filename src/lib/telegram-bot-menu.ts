/**
 * The Telegram bot's button menu: the inline main menu plus the read-only
 * views behind it (today's doses, active medications, adherence, labs, mood).
 *
 * One editable message is the whole navigation surface: `/menu` sends it, a
 * section button edits the SAME message in place, and "‹ Меню" comes back
 * (`editMessageText`), so tapping around never scrolls the chat. Renderers stay
 * pure here — the webhook handlers own the Bot API calls, the same split the
 * reminder keyboards already follow.
 *
 * Everything reads the account it is asked about by id; nothing here resolves
 * a chat to a user (that is `findTelegramUser` in the handlers, the one place
 * the chat-id → user mapping lives).
 */
import { prisma } from "@/lib/db";
import { getUserTodayBounds } from "@/lib/tz/local-day";
import { wallClockInTz } from "@/lib/tz/wall-clock";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { projectTodayIntakesAndRecompute } from "@/lib/medications/scheduling/project-today-intakes";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import type { Locale } from "@/lib/i18n/config";
import type { TelegramInlineKeyboard } from "@/lib/telegram";

/** A rendered menu screen: HTML text plus the keyboard that navigates it. */
export interface MenuView {
  text: string;
  keyboard: TelegramInlineKeyboard;
}

function api(locale: Locale) {
  return getServerTranslator(locale).t;
}

function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** `HH:mm` in the account's timezone; UTC when it has none. */
function hhmm(at: Date, tz: string | null): string {
  const parts = wallClockInTz(at, tz || DEFAULT_TIMEZONE);
  return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

function ddmm(at: Date, tz: string | null): string {
  const parts = wallClockInTz(at, tz || DEFAULT_TIMEZONE);
  return `${String(parts.day).padStart(2, "0")}.${String(parts.month).padStart(2, "0")}.${parts.year}`;
}

/** The "‹ Меню" row every sub-screen ends with. */
function backRow(locale: Locale): { text: string; callback_data: string }[] {
  return [{ text: api(locale)("telegram.menuBack"), callback_data: "menu:main" }];
}

/**
 * The main menu. `webAppUrl` is null on an instance whose public URL is not
 * usable by Telegram (plain http, localhost) — the button then falls back to a
 * plain link row so the section still exists, just outside the messenger.
 */
export function mainMenu(
  locale: Locale,
  webAppUrl: string | null,
): MenuView {
  const t = api(locale);
  const rows: TelegramInlineKeyboard["inline_keyboard"] = [
    [
      { text: t("telegram.menuToday"), callback_data: "menu:today" },
      { text: t("telegram.menuMeds"), callback_data: "menu:meds" },
    ],
    [
      { text: t("telegram.menuAdherence"), callback_data: "menu:adherence" },
      { text: t("telegram.menuLabs"), callback_data: "menu:labs" },
    ],
    [{ text: t("telegram.menuMood"), callback_data: "menu:mood" }],
  ];
  if (webAppUrl) {
    rows.push([
      { text: t("telegram.menuApp"), web_app: { url: webAppUrl } },
    ]);
  }
  rows.push([{ text: t("telegram.menuHelp"), callback_data: "menu:help" }]);
  return {
    text: t("telegram.menuTitle"),
    keyboard: { inline_keyboard: rows },
  };
}

export function helpView(
  locale: Locale,
  webAppUrl: string | null,
): MenuView {
  const t = api(locale);
  const rows: TelegramInlineKeyboard["inline_keyboard"] = [];
  if (webAppUrl) {
    rows.push([{ text: t("telegram.menuApp"), web_app: { url: webAppUrl } }]);
  }
  rows.push(backRow(locale));
  return {
    text: `${t("telegram.helpHeader")}\n\n${t("telegram.helpBody")}\n\n${t("telegram.helpHint")}`,
    keyboard: { inline_keyboard: rows },
  };
}

/** The mood screen reuses the reminder keyboard (`mood:<score>` callbacks). */
export function moodView(locale: Locale): MenuView {
  const t = api(locale);
  return {
    text: t("telegram.moodTitle"),
    keyboard: {
      inline_keyboard: [
        [1, 2, 3, 4, 5].map((score) => ({
          text: String(score),
          callback_data: `mood:${score}`,
        })),
        [
          { text: t("telegram.buttonMoodNote"), callback_data: "mood_note" },
          { text: t("telegram.buttonLater"), callback_data: "mood_later:120" },
        ],
        backRow(locale),
      ],
    },
  };
}

export type TodaySlotStatus = "TAKEN" | "SKIPPED" | "MISSED" | "PENDING";

export interface TodaySlot {
  eventId: string;
  medicationId: string;
  name: string;
  dose: string;
  at: Date;
  status: TodaySlotStatus;
}

/**
 * Today's doses in the user's local day, in clock order.
 *
 * The projection runs first (idempotent) so a daily medication whose pending
 * rows the reminder worker has not minted yet still appears — the same order
 * the dashboard's `buildMedsTodayBlock` uses, and the reason a freshly added
 * medication is visible in the bot without waiting for the next reminder cycle.
 */
export async function todaySlots(
  userId: string,
  tz: string | null,
): Promise<TodaySlot[]> {
  const now = new Date();
  const zone = tz || DEFAULT_TIMEZONE;
  const { start, end } = getUserTodayBounds(now, zone);
  const endExclusive = new Date(end.getTime() + 1);

  await projectTodayIntakesAndRecompute({
    userId,
    userTz: zone,
    todayStart: start,
    todayEnd: endExclusive,
  });

  const events = await prisma.medicationIntakeEvent.findMany({
    where: {
      userId,
      deletedAt: null,
      scheduledFor: { gte: start, lt: endExclusive },
      medication: { active: true, trackIntake: true },
    },
    select: {
      id: true,
      scheduledFor: true,
      takenAt: true,
      skipped: true,
      autoMissed: true,
      medication: { select: { id: true, name: true, dose: true } },
    },
    orderBy: { scheduledFor: "asc" },
  });

  return events.map((event) => ({
    eventId: event.id,
    medicationId: event.medication.id,
    name: event.medication.name,
    dose: event.medication.dose,
    at: event.scheduledFor,
    status: event.skipped
      ? "SKIPPED"
      : event.takenAt
        ? "TAKEN"
        : event.autoMissed
          ? "MISSED"
          : "PENDING",
  }));
}

export async function todayView(
  userId: string,
  tz: string | null,
  locale: Locale,
): Promise<MenuView> {
  const t = api(locale);
  const slots = await todaySlots(userId, tz);
  const now = new Date();

  if (slots.length === 0) {
    return {
      text: `${t("telegram.todayTitle", { date: ddmm(now, tz) })}\n\n${t("telegram.todayEmpty")}`,
      keyboard: { inline_keyboard: [backRow(locale)] },
    };
  }

  const lines = slots.map((slot) => {
    const time = hhmm(slot.at, tz);
    const params = { time, name: escapeHtml(slot.name), dose: escapeHtml(slot.dose) };
    switch (slot.status) {
      case "TAKEN":
        return t("telegram.todayLineTaken", params);
      case "SKIPPED":
        return t("telegram.todayLineSkipped", params);
      case "MISSED":
        return t("telegram.todayLineMissed", params);
      default:
        return t("telegram.todayLinePending", params);
    }
  });

  const taken = slots.filter((slot) => slot.status === "TAKEN").length;
  const header = `${t("telegram.todayTitle", { date: ddmm(now, tz) })}\n`;
  const footer = `\n${t("telegram.todaySummary", { taken, total: slots.length })}`;

  // One row per still-open dose: the name is the take button (the tap the
  // reminder offers), the ⏭ is the skip. Resolved doses need no buttons.
  const rows: TelegramInlineKeyboard["inline_keyboard"] = slots
    .filter((slot) => slot.status === "PENDING" || slot.status === "MISSED")
    .map((slot) => [
      {
        text: t("telegram.todayTake", { name: slot.name.slice(0, 40) }),
        callback_data: `taken:${slot.medicationId}`,
      },
      {
        text: "⏭",
        callback_data: `mskip:${slot.eventId}`,
      },
    ]);
  rows.push(backRow(locale));

  return {
    text: `${header}\n${lines.join("\n")}${footer}`,
    keyboard: { inline_keyboard: rows },
  };
}

export interface MedicationLine {
  name: string;
  dose: string;
  times: string[];
  asNeeded: boolean;
}

export async function activeMedications(
  userId: string,
): Promise<MedicationLine[]> {
  const meds = await prisma.medication.findMany({
    where: { userId, active: true, endedAt: null },
    select: {
      name: true,
      dose: true,
      asNeeded: true,
      schedules: {
        select: { timesOfDay: true, windowStart: true, rrule: true },
        orderBy: { windowStart: "asc" },
      },
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });

  return meds.map((med) => {
    const times = [
      ...new Set(
        med.schedules.flatMap((schedule) =>
          schedule.timesOfDay.length > 0
            ? schedule.timesOfDay
            : [schedule.windowStart],
        ),
      ),
    ].sort();
    return {
      name: med.name,
      dose: med.dose,
      times,
      asNeeded: med.asNeeded,
    };
  });
}

export async function medsView(
  userId: string,
  locale: Locale,
): Promise<MenuView> {
  const t = api(locale);
  const meds = await activeMedications(userId);
  if (meds.length === 0) {
    return {
      text: `${t("telegram.medsTitle")}\n\n${t("telegram.medsEmpty")}`,
      keyboard: { inline_keyboard: [backRow(locale)] },
    };
  }
  const lines = meds.flatMap((med) => [
    t("telegram.medsLine", {
      name: escapeHtml(med.name),
      dose: escapeHtml(med.dose),
    }),
    t("telegram.medsSchedule", {
      times: med.asNeeded
        ? t("telegram.medsAsNeeded")
        : med.times.length > 0
          ? escapeHtml(med.times.join(", "))
          : "—",
    }),
  ]);
  return {
    text: `${t("telegram.medsTitle")}\n\n${lines.join("\n")}`,
    keyboard: { inline_keyboard: [backRow(locale)] },
  };
}

export interface AdherenceWindow {
  taken: number;
  total: number;
  percent: number;
}

/**
 * Adherence over a rolling window counted straight off the intake ledger:
 * every scheduled row that is already due counts in the denominator, a taken
 * (non-skipped) row in the numerator. Deliberately the same arithmetic the
 * compliance payload uses, without its caches — a bot answer is one query, not
 * a dashboard page, and a stale percentage is worse than none.
 */
export async function adherence(
  userId: string,
  days: number,
): Promise<AdherenceWindow> {
  const now = new Date();
  const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: {
      userId,
      deletedAt: null,
      scheduledFor: { gte: since, lt: now },
      medication: { trackIntake: true },
    },
    select: { takenAt: true, skipped: true },
  });
  const total = rows.length;
  const taken = rows.filter((row) => row.takenAt && !row.skipped).length;
  return {
    taken,
    total,
    percent: total === 0 ? 0 : Math.round((taken / total) * 100),
  };
}

export async function adherenceView(
  userId: string,
  locale: Locale,
): Promise<MenuView> {
  const t = api(locale);
  const [week, month] = await Promise.all([
    adherence(userId, 7),
    adherence(userId, 30),
  ]);
  if (week.total === 0 && month.total === 0) {
    return {
      text: `${t("telegram.adherenceTitle")}\n\n${t("telegram.adherenceEmpty")}`,
      keyboard: { inline_keyboard: [backRow(locale)] },
    };
  }
  const params = (window: AdherenceWindow) => ({
    percent: window.percent,
    taken: window.taken,
    total: window.total,
  });
  const lines = [
    t("telegram.adherence7", params(week)),
    t("telegram.adherence30", params(month)),
  ];
  return {
    text: `${t("telegram.adherenceTitle")}\n\n${lines.join("\n")}`,
    keyboard: { inline_keyboard: [backRow(locale)] },
  };
}

export interface LabFinding {
  analyte: string;
  value: string;
  unit: string;
  range: string;
  takenAt: Date;
}

/**
 * The markers outside their reference range from the user's LATEST lab date.
 *
 * "Latest date" rather than "latest per marker" on purpose: a panel is drawn
 * on one day and its abnormal markers are read together; mixing dates would
 * present a year-old TSH next to yesterday's glucose as if they were one
 * picture.
 */
export async function labFindings(userId: string): Promise<{
  takenAt: Date | null;
  findings: LabFinding[];
  total: number;
}> {
  const newest = await prisma.labResult.findFirst({
    where: { userId, deletedAt: null },
    orderBy: { takenAt: "desc" },
    select: { takenAt: true },
  });
  if (!newest) return { takenAt: null, findings: [], total: 0 };

  // Same calendar day as the newest draw, with generous tolerance for lab
  // exports that stamp the whole panel at either end of the day.
  const dayStart = new Date(newest.takenAt.getTime() - 12 * 60 * 60 * 1000);
  const dayEnd = new Date(newest.takenAt.getTime() + 12 * 60 * 60 * 1000);

  const rows = await prisma.labResult.findMany({
    where: { userId, deletedAt: null, takenAt: { gte: dayStart, lte: dayEnd } },
    select: {
      analyte: true,
      value: true,
      valueText: true,
      unit: true,
      referenceLow: true,
      referenceHigh: true,
      takenAt: true,
    },
    orderBy: { analyte: "asc" },
  });

  const findings = rows
    .filter((row) => {
      if (row.value === null) return false;
      const low = row.referenceLow;
      const high = row.referenceHigh;
      if (low === null && high === null) return false;
      return (
        (low !== null && row.value < low) || (high !== null && row.value > high)
      );
    })
    .map((row) => {
      const low = row.referenceLow;
      const high = row.referenceHigh;
      const range =
        low !== null && high !== null
          ? `${low}–${high}`
          : low !== null
            ? `≥ ${low}`
            : `≤ ${high}`;
      return {
        analyte: row.analyte,
        value: row.value === null ? (row.valueText ?? "—") : String(row.value),
        unit: row.unit,
        range,
        takenAt: row.takenAt,
      };
    });

  return { takenAt: newest.takenAt, findings, total: rows.length };
}

export async function labsView(
  userId: string,
  tz: string | null,
  locale: Locale,
): Promise<MenuView> {
  const t = api(locale);
  const { takenAt, findings, total } = await labFindings(userId);
  if (!takenAt) {
    return {
      text: `${t("telegram.labsTitle", { date: "—" })}\n\n${t("telegram.labsEmpty")}`,
      keyboard: { inline_keyboard: [backRow(locale)] },
    };
  }
  const header = t("telegram.labsTitle", { date: ddmm(takenAt, tz) });
  if (findings.length === 0) {
    return {
      text: `${header}\n\n${t("telegram.labsAllNormal")} (${total})`,
      keyboard: { inline_keyboard: [backRow(locale)] },
    };
  }
  const lines = findings.slice(0, 12).map((finding) =>
    t("telegram.labsLine", {
      name: escapeHtml(finding.analyte),
      value: escapeHtml(finding.value),
      unit: escapeHtml(finding.unit),
      range: escapeHtml(finding.range),
    }),
  );
  return {
    text: `${header}\n\n${lines.join("\n")}`,
    keyboard: { inline_keyboard: [backRow(locale)] },
  };
}

