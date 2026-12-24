/**
 * v1.22 — generalised inline "confirm → apply" Coach action cards.
 *
 * The propose→confirm moat already ships for ONE action type — the cadence
 * reminder (`suggest-reminder.ts` CADENCE_CATALOG → `suggestion` SSE frame →
 * `reminder-suggestion-card.tsx` → `POST /api/coach/reminder-suggestions`).
 * This module generalises it: the Coach may append a `---SUGGEST-ACTION---`
 * block naming ONE action type from a CLOSED allowlist plus bounded,
 * server-resolvable params. The route strips it, validates it, and emits an
 * additive `suggestedAction` SSE frame the client renders as a one-tap confirm
 * card. Confirm POSTs to `POST /api/coach/suggested-actions`, which builds the
 * entity FIELD-BY-FIELD from a server-resolved spec.
 *
 * HARD SAFETY (matches the design §3.6):
 *   - NEVER auto-apply. The frame is additive; the prose stands alone if
 *     ignored. Only the user's confirm tap creates anything.
 *   - CLOSED allowlist only. The model names an action type + bounded params;
 *     it can never mint an arbitrary entity or widen a schedule (the interval
 *     is a closed preset id resolved on the server, never a free rrule).
 *   - NO clinical / medication changes via this path. The allowlist excludes
 *     anything that creates/edits a medication, a dose, or a clinical target.
 *
 * Defence-in-depth mirrors the other sentinels: a byte cap, a single block, the
 * fields validated, a malformed block dropped (the user never sees the marker).
 */
import { blockField, cutCoachBlock } from "@/lib/ai/coach/sentinel-block";

/**
 * The system-prompt clause teaching the model to emit `---SUGGEST-ACTION---`.
 * Appended to the assembled Coach system prompt in the chat route. Provider-
 * neutral; EN + DE only. Names ONLY the closed allowlist — never medication or
 * clinical changes.
 */
export function buildSuggestActionAddendum(locale: string | undefined): string {
  if (locale?.toLowerCase().startsWith("de")) {
    return `WENN eine deiner Empfehlungen mit einem Tipp umsetzbar ist, biete sie als bestätigbare Aktion an — hänge GENAU EINEN Block ans Ende deiner Antwort. NUR diese geschlossene Liste, NIEMALS Medikamente oder klinische Ziele:
---SUGGEST-ACTION---
action: checkup.create        # eine Vorsorge-/Check-up-Erinnerung
label: <kurzer Titel, z. B. Jährliches Blutbild>
interval: <yearly | halfYearly | quarterly | monthly>
---END---
oder
---SUGGEST-ACTION---
action: reminder.note         # eine Erinnerung, auf etwas zurückzukommen
note: <kurz, worum es geht>
when: <optional: ISO-Datum | +Nd / +Nw | NEXT_BP_LOGGED …>
metric: <optional>
---END---
Wende NIEMALS etwas selbst an — die Person bestätigt mit einem Tipp. Schlage höchstens eine Aktion pro Antwort vor und nur, wenn sie klar hilfreich ist.`;
  }
  return `WHEN one of your recommendations is actionable with a reminder, offer it as a confirmable action — append EXACTLY ONE block at the end of your reply. ONLY this closed allowlist, NEVER a medication or clinical target:
---SUGGEST-ACTION---
action: checkup.create        # a preventive-care / check-up reminder
label: <short title, e.g. Annual blood panel>
interval: <yearly | halfYearly | quarterly | monthly>
---END---
or
---SUGGEST-ACTION---
action: reminder.note         # a reminder to revisit something
note: <short, what to bring back>
when: <optional: ISO date | +Nd / +Nw | NEXT_BP_LOGGED …>
metric: <optional>
---END---
NEVER apply anything yourself — the user confirms with a tap. Suggest at most one action per reply, and only when it is clearly helpful.`;
}

const SENTINEL_BYTE_CAP = 1024;

/** The CLOSED action-type allowlist. NEVER add a clinical / medication type. */
export const SUGGESTED_ACTION_TYPES = [
  "checkup.create",
  "reminder.note",
] as const;
export type SuggestedActionType = (typeof SUGGESTED_ACTION_TYPES)[number];

export function isSuggestedActionType(v: string): v is SuggestedActionType {
  return (SUGGESTED_ACTION_TYPES as readonly string[]).includes(v);
}

/** Field caps shared with the route Zod gate. */
export const CHECKUP_LABEL_MAX_CHARS = 120;
export const ACTION_NOTE_MAX_CHARS = 280;
export const ACTION_METRIC_MAX_CHARS = 60;

/**
 * Closed cadence catalog for `checkup.create`. The model names ONLY a preset
 * id; the server owns the RRULE so the model cannot mint an arbitrary schedule.
 * A preventive-care item is, by nature, infrequent — the set is deliberately
 * coarse (monthly at the tightest).
 */
export const CHECKUP_INTERVAL_CATALOG: Readonly<
  Record<string, { id: string; rrule: string; labelKey: string }>
> = Object.freeze({
  yearly: {
    id: "yearly",
    rrule: "FREQ=YEARLY;INTERVAL=1",
    labelKey: "coach.suggestedAction.interval.yearly",
  },
  halfYearly: {
    id: "halfYearly",
    rrule: "FREQ=MONTHLY;INTERVAL=6",
    labelKey: "coach.suggestedAction.interval.halfYearly",
  },
  quarterly: {
    id: "quarterly",
    rrule: "FREQ=MONTHLY;INTERVAL=3",
    labelKey: "coach.suggestedAction.interval.quarterly",
  },
  monthly: {
    id: "monthly",
    rrule: "FREQ=MONTHLY;INTERVAL=1",
    labelKey: "coach.suggestedAction.interval.monthly",
  },
});
export type CheckupIntervalId = keyof typeof CHECKUP_INTERVAL_CATALOG;

export function isCheckupIntervalId(v: string): v is CheckupIntervalId {
  return Object.prototype.hasOwnProperty.call(CHECKUP_INTERVAL_CATALOG, v);
}

/**
 * The validated params the SSE frame carries + the confirm route accepts. A
 * discriminated union keyed on `actionType`, so the route switch is exhaustive.
 */
export type SuggestedActionParams =
  | { actionType: "checkup.create"; label: string; interval: CheckupIntervalId }
  | {
      actionType: "reminder.note";
      note: string;
      when?: string;
      metric?: string;
    };

/** The DTO the `suggestedAction` SSE frame carries (additive; older clients drop it). */
export interface CoachSuggestedAction {
  actionType: SuggestedActionType;
  /** Plain-text preview of what will be created (the model's own content). */
  summary: string;
  /** i18n key for the action-type heading on the card. */
  titleKey: string;
  params: SuggestedActionParams;
}

const METRIC_KEY_RE = /^[A-Za-z][A-Za-z0-9_]*$/;

export interface SuggestActionParseResult {
  prose: string;
  action: CoachSuggestedAction | null;
  malformed: boolean;
}

/** Resolve the per-action params from the block body; null = drop (malformed). */
function resolveActionParams(
  actionType: SuggestedActionType,
  body: string,
): { params: SuggestedActionParams; summary: string; titleKey: string } | null {
  if (actionType === "checkup.create") {
    const labelRaw = blockField(body, "label");
    const intervalRaw = blockField(body, "interval");
    if (!labelRaw || !intervalRaw) return null;
    const label = labelRaw.slice(0, CHECKUP_LABEL_MAX_CHARS).trim();
    if (!label) return null;
    if (!isCheckupIntervalId(intervalRaw)) return null;
    return {
      params: { actionType, label, interval: intervalRaw },
      summary: label,
      titleKey: "coach.suggestedAction.checkup.title",
    };
  }

  // reminder.note
  const noteRaw = blockField(body, "note");
  if (!noteRaw) return null;
  const note = noteRaw.slice(0, ACTION_NOTE_MAX_CHARS).trim();
  if (!note) return null;
  const params: SuggestedActionParams = { actionType: "reminder.note", note };
  const whenRaw = blockField(body, "when");
  if (whenRaw) params.when = whenRaw.slice(0, 32);
  const metricRaw = blockField(body, "metric");
  if (metricRaw && METRIC_KEY_RE.test(metricRaw)) {
    params.metric = metricRaw.slice(0, ACTION_METRIC_MAX_CHARS).toUpperCase();
  }
  return {
    params,
    summary: note,
    titleKey: "coach.suggestedAction.note.title",
  };
}

/**
 * Strip the `---SUGGEST-ACTION---` block and resolve it into a closed action.
 * An unknown action type, or a missing / invalid param, drops the action
 * (`malformed: true`) while still removing the raw marker from the prose.
 */
export function parseSuggestAction(raw: string): SuggestActionParseResult {
  const { prose, body } = cutCoachBlock(
    raw,
    "SUGGEST-ACTION",
    SENTINEL_BYTE_CAP,
  );
  if (body === null) return { prose, action: null, malformed: prose !== raw };

  const actionRaw = blockField(body, "action");
  if (!actionRaw || !isSuggestedActionType(actionRaw)) {
    return { prose, action: null, malformed: true };
  }

  const resolved = resolveActionParams(actionRaw, body);
  if (!resolved) return { prose, action: null, malformed: true };

  return {
    prose,
    action: {
      actionType: actionRaw,
      summary: resolved.summary,
      titleKey: resolved.titleKey,
      params: resolved.params,
    },
    malformed: false,
  };
}
