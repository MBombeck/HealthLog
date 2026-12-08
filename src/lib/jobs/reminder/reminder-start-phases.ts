/**
 * Start-anchored reminder phases (local fork).
 *
 * The upstream worker anchors its phase windows to the END of the schedule's
 * wall-clock span: GREEN opens `greenMinBefore` minutes before `windowEnd`.
 * For a dose whose span is 22:00–23:59 that puts the FIRST reminder at 22:59,
 * an hour after the dose was due — and for a point slot (22:00–22:00) it fires
 * YELLOW at 21:30 plus ORANGE at 22:00, i.e. two chimes inside one hour.
 *
 * Household behaviour we actually want, and what this module resolves:
 *
 *   at the dose time            → one reminder ("пора принять")
 *   +`pending` minutes          → still unlogged (soft nudge)
 *   +`overdue` minutes          → overdue
 *   +`missed` minutes           → missed (the worker also mints the missed row)
 *
 * The Telegram sender keeps exactly ONE live message per slot: every
 * escalation deletes the previous message of the same slot before it sends,
 * so the chat never accumulates four bubbles for one pill.
 *
 * Opt in with REMINDER_PHASE_ANCHOR=start; the default is the upstream
 * end-anchored ladder, so an unconfigured install keeps the shipped contract.
 */
import { envOr } from "@/lib/env";

export type StartPhaseName = "GREEN" | "YELLOW" | "ORANGE" | "RED";

/** Which anchoring the worker uses. Default: the span end, as upstream. */
export function reminderPhaseAnchor(): "start" | "end" {
  const raw = envOr("REMINDER_PHASE_ANCHOR", "end").toLowerCase();
  return raw === "start" ? "start" : "end";
}

interface Escalation {
  pending: number;
  overdue: number;
  missed: number;
}

function positiveOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

/**
 * Minutes after the dose time at which each escalation fires.
 * `REMINDER_ESCALATION_MINUTES="30,120,240"` (default).
 */
export function escalationMinutes(): Escalation {
  const parsed = envOr("REMINDER_ESCALATION_MINUTES", "30,120,240")
    .split(",")
    .map((part) => Number(part.trim()));
  const pending = positiveOr(parsed[0], 30);
  const overdue = Math.max(positiveOr(parsed[1], 120), pending + 1);
  const missed = Math.max(positiveOr(parsed[2], 240), overdue + 1);
  return { pending, overdue, missed };
}

/**
 * The phase of a slot, from the minutes elapsed since its dose time.
 * A negative elapsed (a slot still in the future) has no phase yet.
 */
export function determineStartPhase(
  elapsedMinutes: number,
): StartPhaseName | null {
  if (!Number.isFinite(elapsedMinutes) || elapsedMinutes < 0) return null;
  const { pending, overdue, missed } = escalationMinutes();
  if (elapsedMinutes < pending) return "GREEN";
  if (elapsedMinutes < overdue) return "YELLOW";
  if (elapsedMinutes < missed) return "ORANGE";
  return "RED";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

type Bundle = "ru" | "en" | "de";

function bundleFor(locale: string | null | undefined): Bundle {
  const value = (locale ?? "").slice(0, 2).toLowerCase();
  if (value === "ru") return "ru";
  if (value === "de") return "de";
  return "en";
}

/** `{title, body}` per phase and bundle; `{elapsed}` is the minutes past due. */
const COPY: Record<
  Bundle,
  Record<StartPhaseName, { title: string; body: string }>
> = {
  ru: {
    GREEN: { title: "💊 Пора принять: {name}", body: "💊 Пора принять" },
    YELLOW: {
      title: "🟡 Ещё не отмечено: {name}",
      body: "🟡 Ещё не отмечено\nПрошло {elapsed} мин.",
    },
    ORANGE: {
      title: "🟠 Просрочено: {name}",
      body: "🟠 Просрочено\nПрошло {elapsed} мин.",
    },
    RED: {
      title: "🔴 Пропущено: {name}",
      body: "🔴 Пропущено\nОтмечено как пропущенное.",
    },
  },
  de: {
    GREEN: { title: "💊 Jetzt einnehmen: {name}", body: "💊 Jetzt einnehmen" },
    YELLOW: {
      title: "🟡 Noch nicht erfasst: {name}",
      body: "🟡 Noch nicht erfasst\nSeit {elapsed} Min. fällig.",
    },
    ORANGE: {
      title: "🟠 Überfällig: {name}",
      body: "🟠 Überfällig\nSeit {elapsed} Min. fällig.",
    },
    RED: {
      title: "🔴 Verpasst: {name}",
      body: "🔴 Verpasst\nAls verpasst vermerkt.",
    },
  },
  en: {
    GREEN: { title: "💊 Time to take: {name}", body: "💊 Time to take" },
    YELLOW: {
      title: "🟡 Not logged yet: {name}",
      body: "🟡 Not logged yet\n{elapsed} min past due.",
    },
    ORANGE: {
      title: "🟠 Overdue: {name}",
      body: "🟠 Overdue\n{elapsed} min past due.",
    },
    RED: {
      title: "🔴 Missed: {name}",
      body: "🔴 Missed\nRecorded as missed.",
    },
  },
};

/**
 * Message copy for a start-anchored phase. Kept inline (a fork-local feature;
 * no new catalog keys means no locale-parity churn), in Russian, English and
 * German — every other locale falls back to English.
 */
export function getStartPhaseMessage(
  phase: StartPhaseName,
  medName: string,
  doseInfo: string,
  timeWindow: string,
  elapsedMinutes: number,
  locale: string | null | undefined,
): { title: string; message: string } {
  const copy = COPY[bundleFor(locale)][phase];
  const elapsed = String(Math.max(0, Math.round(elapsedMinutes)));
  const fill = (template: string) =>
    template.replace(/\{name\}/g, medName).replace(/\{elapsed\}/g, elapsed);
  const body = `<b>${escapeHtml(medName)}</b> (${escapeHtml(doseInfo)}, ${escapeHtml(timeWindow)})`;
  return {
    title: fill(copy.title),
    message: `${fill(copy.body)}\n${body}`,
  };
}
