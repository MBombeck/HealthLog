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
import {
  TRACKED_INTAKE_EVENT_WHERE,
  TRACKED_INTAKE_WHERE,
} from "@/lib/medications/intake-tracking";
import { getUserTodayBounds } from "@/lib/tz/local-day";
import { wallClockInTz } from "@/lib/tz/wall-clock";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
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
  return [
    { text: api(locale)("telegram.menuBack"), callback_data: "menu:main" },
  ];
}

/**
 * The main menu. `webAppUrl` is null on an instance whose public URL is not
 * usable by Telegram (plain http, localhost) — the button then falls back to a
 * plain link row so the section still exists, just outside the messenger.
 */
export function mainMenu(locale: Locale, webAppUrl: string | null): MenuView {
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
    rows.push([{ text: t("telegram.menuApp"), web_app: { url: webAppUrl } }]);
  }
  rows.push([{ text: t("telegram.menuHelp"), callback_data: "menu:help" }]);
  return {
    text: t("telegram.menuTitle"),
    keyboard: { inline_keyboard: rows },
  };
}

export function helpView(locale: Locale, webAppUrl: string | null): MenuView {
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
  eventId: string | null;
  medicationId: string;
  name: string;
  dose: string;
  at: Date;
  status: TodaySlotStatus;
  /** A taken/skipped fact recorded away from this slot's own time. */
  unscheduled?: boolean;
}

const WEEKDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

/** Does this schedule fire on the given local weekday (0 = Sunday)? */
function scheduleRunsOn(
  schedule: {
    daysOfWeek: string | null;
    rrule: string | null;
    cyclicOnWeeks: number | null;
    cyclicOffWeeks: number | null;
  },
  weekday: number,
  dayIndex: number,
): boolean {
  if (schedule.daysOfWeek) {
    const days = schedule.daysOfWeek
      .split(",")
      .map((part) => Number(part.trim()))
      .filter((part) => Number.isFinite(part));
    if (days.length > 0 && !days.includes(weekday)) return false;
  }
  const byDay = /BYDAY=([A-Z,]+)/.exec(schedule.rrule ?? "")?.[1];
  if (byDay) {
    const codes = byDay.split(",");
    if (!codes.includes(WEEKDAY_CODES[weekday])) return false;
  }
  // Weekly on/off cycles: an "off" week is a week the dose is not taken.
  const cycle = (schedule.cyclicOnWeeks ?? 0) + (schedule.cyclicOffWeeks ?? 0);
  if (cycle > 0 && schedule.cyclicOnWeeks) {
    if (Math.floor(dayIndex / 7) % cycle >= schedule.cyclicOnWeeks)
      return false;
  }
  return true;
}

/**
 * Today's doses, built from the SCHEDULE and then reconciled with the intake
 * ledger.
 *
 * Reading only `MedicationIntakeEvent` rows loses a dose whenever the ledger
 * row was superseded: a dose logged by hand collapses the pending row and
 * tombstones it, and a reader that skips tombstones then shows the medication
 * as if it were not scheduled at all (that is how Trileptal — 22:00 daily —
 * vanished from today's list while the web API reported 3 doses instead of 4).
 * Enumerating the plan first is what makes "today" match what the person knows
 * they have to take; the ledger only supplies the status.
 */
export async function todaySlots(
  userId: string,
  tz: string | null,
): Promise<TodaySlot[]> {
  const now = new Date();
  const zone = tz || DEFAULT_TIMEZONE;
  const { start, end } = getUserTodayBounds(now, zone);
  const endExclusive = new Date(end.getTime() + 1);
  const parts = wallClockInTz(now, zone);
  const dayIndex = Math.floor(start.getTime() / (24 * 60 * 60 * 1000));

  const meds = await prisma.medication.findMany({
    where: { userId, active: true, ...TRACKED_INTAKE_WHERE, asNeeded: false },
    select: {
      id: true,
      name: true,
      dose: true,
      startsOn: true,
      endsOn: true,
      pausedAt: true,
      schedules: {
        select: {
          timesOfDay: true,
          windowStart: true,
          daysOfWeek: true,
          rrule: true,
          cyclicOnWeeks: true,
          cyclicOffWeeks: true,
          scheduleType: true,
        },
      },
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });

  const events = await prisma.medicationIntakeEvent.findMany({
    where: {
      userId,
      // Tombstones included on purpose: a superseded row still records that
      // the dose was taken, and dropping it is what hid the medication.
      scheduledFor: { gte: start, lt: endExclusive },
    },
    select: {
      id: true,
      medicationId: true,
      scheduledFor: true,
      takenAt: true,
      skipped: true,
      autoMissed: true,
      deletedAt: true,
    },
    orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
  });

  const slots: TodaySlot[] = [];

  for (const med of meds) {
    if (med.pausedAt) continue;
    if (med.startsOn && med.startsOn > end) continue;
    if (med.endsOn && med.endsOn < start) continue;

    for (const schedule of med.schedules) {
      // PRN schedules are "as needed": nothing to enumerate for the day.
      if (schedule.scheduleType === "PRN") continue;
      if (!scheduleRunsOn(schedule, parts.weekday, dayIndex)) continue;
      const times =
        schedule.timesOfDay.length > 0
          ? schedule.timesOfDay
          : [schedule.windowStart];
      for (const time of times) {
        const [hour, minute] = time.split(":").map(Number);
        if (!Number.isFinite(hour) || !Number.isFinite(minute)) continue;
        // The slot's instant, from the local wall clock of this very day.
        const at = new Date(start.getTime() + (hour * 60 + minute) * 60 * 1000);

        // The ledger row for this slot: same wall-clock minute (a pending row
        // is minted exactly on the slot), tolerating DST weirdness by also
        // accepting anything within the hour.
        const sameSlot = events.filter(
          (event) =>
            event.medicationId === med.id &&
            Math.abs(event.scheduledFor.getTime() - at.getTime()) <=
              60 * 60 * 1000,
        );
        const live = sameSlot.find((event) => event.deletedAt === null);
        const taken = sameSlot.find((event) => event.takenAt !== null);
        const skipped = sameSlot.find((event) => event.skipped);
        const missed = sameSlot.find((event) => event.autoMissed);

        let status: TodaySlotStatus = "PENDING";
        if (taken) status = "TAKEN";
        else if (skipped) status = "SKIPPED";
        else if (missed) status = "MISSED";
        else if (at.getTime() < now.getTime() - 2 * 60 * 60 * 1000) {
          // Two hours past the slot with nothing recorded: treat it as
          // missed rather than pretend it is still upcoming.
          status = "MISSED";
        }

        slots.push({
          eventId: (live ?? sameSlot[0])?.id ?? null,
          medicationId: med.id,
          name: med.name,
          dose: med.dose,
          at,
          status,
        });
      }
    }
  }

  // Taken doses recorded away from their slot (a hand-logged dose, a PRN dose
  // that was actually scheduled): surfaced so the day is not silently short.
  const scheduledKeys = new Set(
    slots.map((slot) => `${slot.medicationId}|${slot.at.getTime()}`),
  );
  for (const event of events) {
    if (event.takenAt === null) continue;
    if (event.deletedAt !== null) continue;
    const near = slots.find(
      (slot) =>
        slot.medicationId === event.medicationId &&
        Math.abs(slot.at.getTime() - event.scheduledFor.getTime()) <=
          3 * 60 * 60 * 1000,
    );
    if (near) {
      if (scheduledKeys.has(`${near.medicationId}|${near.at.getTime()}`))
        continue;
    }
    const med = meds.find((candidate) => candidate.id === event.medicationId);
    if (!med) continue;
    slots.push({
      eventId: event.id,
      medicationId: event.medicationId,
      name: med.name,
      dose: med.dose,
      at: event.scheduledFor,
      status: "TAKEN",
      unscheduled: true,
    });
  }

  return slots.sort((a, b) => a.at.getTime() - b.at.getTime());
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
    const params = {
      time,
      name: escapeHtml(slot.name),
      dose: escapeHtml(slot.dose),
    };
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
    .map((slot) => {
      const row = [
        {
          text: t("telegram.todayTake", { name: slot.name.slice(0, 40) }),
          callback_data: `taken:${slot.medicationId}`,
        },
      ];
      // Skip needs a ledger row to skip; a slot the worker has not minted yet
      // can only be taken.
      if (slot.eventId) {
        row.push({ text: "⏭", callback_data: `mskip:${slot.eventId}` });
      }
      return row;
    });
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
        orderBy: [{ windowStart: "asc" }, { id: "asc" }],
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
      ...TRACKED_INTAKE_EVENT_WHERE,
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
