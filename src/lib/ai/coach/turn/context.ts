/**
 * Assemble everything a Coach turn tells the model: the user's prefs, the
 * snapshot, the self-context, the scheduled doses, the system prompt, the
 * conversation window, an optional pinned workout, and the fenced provider
 * prompts. Also starts the per-turn memory capture off the request path.
 */
import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import { isModuleEnabled } from "@/lib/modules/gate";
import type { Locale } from "@/lib/i18n/config";
import { localeLanguageNames as LANGUAGE_NAMES } from "@/lib/i18n/config";
import type { CoachScope } from "@/lib/ai/coach/types";
import { enqueueCoachMemoryRefresh } from "@/lib/ai/coach/coach-memory-shared";
import { instructionLocale } from "@/lib/ai/prompts/output-language";
import { emergencyNote } from "@/lib/ai/coach/emergency-note";
import {
  marked,
  withEmergencyMark,
  type EmergencyHelp,
} from "@/lib/ai/coach/emergency-number";
import { storeDeterministicFacts } from "@/lib/ai/coach/facts";
import {
  buildCoachTurnNotes,
  getCoachSystemPrompt,
} from "@/lib/ai/coach/system-prompt";
import {
  openerArchetypeHint,
  shouldUseNameForTurn,
  firstNameFromDisplayName,
} from "@/lib/ai/prompts/opener-archetype";
import { getSelfContextTextForUser } from "@/lib/ai/coach/about-me";
import {
  buildCoachSnapshot,
  type CoachSnapshotResult,
} from "@/lib/ai/coach/snapshot";
import {
  buildCoachProviderPrompts,
  buildCoachTurnContext,
  type CoachTurnContext,
} from "@/lib/ai/coach/chat-request-builder";
import { buildWorkoutEvidenceSection } from "@/lib/ai/coach/workout-evidence-builder";
import {
  fitLabsAsked,
  readLabsNamedIn,
} from "@/lib/ai/coach/lab-question-match";
import { MAX_SNAPSHOT_CHARS } from "@/lib/ai/coach/snapshot-prelude";
import { localInstants } from "@/lib/ai/coach/tools/local-instants";
import type { CoachLabsBlock } from "@/lib/ai/coach/labs-snapshot";
import {
  getScheduledDosePlan,
  type ScheduledDose,
} from "@/lib/medications/scheduled-doses";
import { getMedicationNames } from "@/lib/medications/medication-names";
import { buildRememberAddendum } from "@/lib/ai/coach/reminders";
import { buildSuggestActionAddendum } from "@/lib/ai/coach/suggest-action";
import {
  parseCoachPrefs,
  type CoachPrefs,
} from "@/lib/validations/coach-prefs";
import {
  clampWindow,
  reachFromPrefs,
  type CoachHistoryReach,
} from "@/lib/ai/coach/history-reach";

import type { TurnConversation } from "./types";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

export interface TurnContext {
  coachPrefs: CoachPrefs;
  /**
   * How far back this turn may read: the saved `defaultWindow` as a limit.
   * Every snapshot build and tool call of the turn honours it.
   */
  reach: CoachHistoryReach;
  /**
   * v1.22 (#89) — the upstream timeout for THIS turn's provider call. On the
   * streaming (local) path it is the per-idle-gap ceiling; on the buffered
   * path it is the whole-call ceiling.
   */
  aiResponseTimeoutMs: number;
  effectiveScope: CoachScope | undefined;
  snapshot: CoachSnapshotResult;
  aboutMe: string | null;
  /** The active doses' magnitudes, the Grounding Ledger's `schedule` source. */
  scheduleDoses: number[];
  /** The active medications with their doses, which the dose screen reads. */
  dosePlan: ScheduledDose[];
  /** The schedule's medication names, which the outbound dose screen reads. */
  medicationNames: string[];
  turnContext: CoachTurnContext;
  workoutEvidence: Record<string, unknown> | null;
  /**
   * The lab markers the message names, with their history, for a chain that
   * cannot call tools (`lab-question-match.ts`); `null` in tool mode, where
   * the model reads them through `get_labs`, and when the message names none.
   */
  labsAsked: CoachLabsBlock | null;
  systemPrompt: string;
  userPrompt: string;
  /**
   * v1.43 (#1217) — the lines that change every turn (opener hint, name
   * clause), for the user message. Empty when none apply.
   */
  turnNotes: string;
}

/**
 * A chain without tools never reaches `get_labs`: the history of a marker the
 * person names is read from the question instead. Fail-open: a failed read
 * leaves the snapshot as it was. It rides inside the snapshot bound, at most
 * half of it, and the snapshot gets what is left.
 */
async function readLabsAskedWithinBound(
  userId: string,
  message: string,
  reach: CoachHistoryReach,
  args: { snapshotChars?: number; toolMode?: boolean },
): Promise<{ labsAsked: CoachLabsBlock | null; snapshotChars?: number }> {
  if (args.toolMode)
    return { labsAsked: null, snapshotChars: args.snapshotChars };
  const bound = args.snapshotChars ?? MAX_SNAPSHOT_CHARS;
  const read = await readLabsNamedIn(userId, message, reach).catch(() => null);
  const labsAsked = read ? fitLabsAsked(read, Math.floor(bound / 2)) : null;
  if (!labsAsked) return { labsAsked: null, snapshotChars: args.snapshotChars };
  // `,"labsAsked":` beside the block's own JSON.
  const chars = JSON.stringify(labsAsked).length + ',"labsAsked":'.length;
  return { labsAsked, snapshotChars: bound - chars };
}

/**
 * The snapshot a chain without tools answers from, its times on the person's
 * clock. A tool result gets the same in the executor. Prompt text and graded
 * sections stay one record.
 */
async function onLocalClock(
  userId: string,
  snapshot: CoachSnapshotResult,
): Promise<CoachSnapshotResult> {
  const sections = await localInstants(userId, snapshot.sections);
  if (sections === snapshot.sections) return snapshot;
  return { ...snapshot, sections, snapshotJson: JSON.stringify(sections) };
}

export async function assembleTurnContext(args: {
  userId: string;
  locale: Locale;
  message: string;
  scope: CoachScope | undefined;
  guidedQuestion: string | undefined;
  workoutId: string | undefined;
  conversation: TurnConversation;
  /** The snapshot cap the turn's provider chain allows. */
  snapshotChars?: number;
  /**
   * Whether the chain calls tools. Without them the markers the message names
   * are read here, as `get_labs` would have read them.
   */
  toolMode?: boolean;
  emergency?: EmergencyHelp;
}): Promise<TurnContext> {
  const { userId, locale, message, scope, guidedQuestion, workoutId } = args;
  const { conversationId, priorTurns, priorSummary } = args.conversation;

  // Build the prompt: system + (optional) snapshot + recent history +
  // the new user message. v1.4.23 — fold per-user prefs into the
  // system-prompt prefix; the snapshot builder reads the same prefs
  // separately so excluded metrics never even leave the DB.
  //
  // v1.4.25 — `coachPrefs.defaultWindow` is the user's saved
  // analysis-window preference, merged into the snapshot scope when the
  // client didn't supply a per-conversation window.
  const prefsRow = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      coachPrefsJson: true,
      displayName: true,
      // v1.22 (#89) — per-user response timeout (seconds), mainly for slow
      // local/self-hosted backends. Threaded onto the provider call.
      aiResponseTimeoutSeconds: true,
    },
  });
  const coachPrefs = parseCoachPrefs(prefsRow?.coachPrefsJson);
  // v1.22 (#89) — a generous ~180 s default replaces the legacy 60 s client
  // default that timed the Coach out on an MLX/exo backend whose first
  // request loads the model. Clamped to sane bounds at write-time.
  const aiResponseTimeoutMs =
    prefsRow?.aiResponseTimeoutSeconds != null
      ? prefsRow.aiResponseTimeoutSeconds * 1000
      : 180_000;
  // The saved window is a limit as well as the default: a
  // client-sent window (header pill, deep link) may narrow it, never widen it.
  const reach = reachFromPrefs(coachPrefs);
  const requestedWindow = scope?.window ?? coachPrefs.defaultWindow;
  const effectiveScope: CoachScope = {
    ...(scope ?? {}),
    ...(requestedWindow !== undefined
      ? { window: clampWindow(requestedWindow, reach) }
      : {}),
  };
  const asked = await readLabsAskedWithinBound(userId, message, reach, args);
  const labsAsked = await localInstants(userId, asked.labsAsked);
  const built = await buildCoachSnapshot(userId, effectiveScope, {
    reach,
    maxChars: asked.snapshotChars,
  });
  const snapshot = args.toolMode ? built : await onLocalClock(userId, built);
  // v1.15.20 — the user-authored "about me" self-description (Settings →
  // AI) rides the system prompt as a delimited, user-provided context
  // block. Fail-open: a missing / undecryptable text yields null and the
  // prompt is byte-identical to the pre-feature one.
  // v1.16.0 — composed self-context: structured questionnaire fields
  // plus age/gender merged in from the User profile.
  const aboutMe = await getSelfContextTextForUser(userId, locale);
  // v1.32.9 (Coach Guard II / G3) — the user's active medication doses, for the
  // Grounding Ledger's `schedule` source AND the schedule-gated dose
  // continuation exemption. A read failure yields an empty plan, under which
  // the screen trusts no stated amount (fail closed).
  const dosePlan = await getScheduledDosePlan(userId).catch(
    (): ScheduledDose[] => [],
  );
  const scheduleDoses = [...new Set(dosePlan.map((entry) => entry.dose))];
  const medicationNames = await getMedicationNames(userId).catch(() => []);
  // v1.22 — the canonical system-prompt module is owned elsewhere, so
  // the two memory/action clauses are appended at assembly time here: one
  // teaches the model to emit `---REMEMBER---` (durable "remind me" capture),
  // one teaches the closed `---SUGGEST-ACTION---` confirm-card allowlist. Both
  // are provider-neutral sentinels stripped from the prose before it streams.
  // v1.22 — per-turn personalization: a sparse, hash-gated first name and
  // an opener-archetype hint so multi-turn sessions vary. The turn index is the
  // count of prior turns, so the name surfaces on ~1-in-3 turns, varied and
  // never on a fixed cadence; both omit cleanly when no display name is set.
  const turnIndex = priorTurns.length;
  const firstName = firstNameFromDisplayName(prefsRow?.displayName ?? null);
  const coachPersonalization = {
    firstName,
    mayUseName:
      firstName != null && shouldUseNameForTurn(`${userId}:${turnIndex}`),
    openerHint: openerArchetypeHint(`${userId}:${turnIndex}`, locale),
  };
  // v1.43 (#1217) — the system prompt is stable per person; the per-turn
  // personalization travels in the user message (`turnNotes`), so the
  // provider's cached prefix survives from one turn to the next.
  const baseSystemPrompt = [
    getCoachSystemPrompt(locale, coachPrefs, aboutMe),
    ...(args.emergency ? [emergencyNote(locale, args.emergency)] : []),
  ].join("\n\n");
  const turnNotes = buildCoachTurnNotes(locale, coachPersonalization);
  const turnContext = buildCoachTurnContext({
    priorTurns: priorTurns.map((turn) => marked(turn, args.emergency)),
    priorSummary:
      priorSummary && withEmergencyMark(priorSummary, args.emergency),
    message,
    guidedQuestion,
  });
  const { isFirstTurn } = turnContext;
  // The memory refresh below rewrites the rolling summary and extracts durable
  // facts off the request path; this turn uses the summary already on disk.
  // Always-remember categories (allergies, intolerances, self-reported
  // diagnoses) cannot wait for it, so the deterministic pattern pass, which is
  // provider-free and deduped, runs on every user turn.
  fireAndForget(
    () =>
      storeDeterministicFacts({
        conversationId,
        userId,
        message,
        locale,
      }),
    { action: "coach.facts.store" },
  );
  // Every turn enqueues the refresh; the job waits for the conversation to go
  // quiet and runs once per conversation, so a short chat is remembered too.
  fireAndForget(
    () =>
      enqueueCoachMemoryRefresh({
        conversationId,
        userId,
        // Model-facing memory prose exists in de/en only; English serves
        // every other locale rather than German.
        locale: instructionLocale(locale),
      }),
    { action: "coach.memory.enqueue" },
  );

  // A workout launch is an optional narrowing of Coach, not permission to
  // bypass the workouts module. Disabled modules contribute no read and no
  // provider payload; the generic conversation still proceeds.
  //
  // The workout is the one the conversation was opened from, kept on the
  // conversation, so every turn carries its evidence: provider calls are
  // stateless, and a follow-up question about the same workout was otherwise
  // answered without it. A new conversation has stored the launch id already.
  const scopedWorkoutId =
    args.conversation.workoutId ?? (isFirstTurn ? workoutId : undefined);
  const workoutsEnabled =
    !scopedWorkoutId || (await isModuleEnabled(userId, "workouts"));
  const workoutEvidence =
    scopedWorkoutId && workoutsEnabled
      ? await buildWorkoutEvidenceSection(userId, scopedWorkoutId, reach)
      : null;
  if (scopedWorkoutId) {
    annotate({
      action: { name: "coach.launch.scoped" },
      meta: {
        source: "workout",
        // Whether the narrow actually resolved. A foreign / stale id finds
        // nothing and the conversation simply proceeds unscoped.
        resolved: workoutEvidence !== null,
        firstTurn: isFirstTurn,
      },
    });
  }
  const { systemPrompt, userPrompt } = buildCoachProviderPrompts({
    baseSystemPrompt,
    rememberAddendum: buildRememberAddendum(locale),
    suggestActionAddendum: buildSuggestActionAddendum(locale),
    languageName: LANGUAGE_NAMES[locale],
    snapshotJson: snapshot.snapshotJson,
    referenceGrounding: snapshot.referenceGrounding,
    workoutEvidence,
    labsAsked,
    turnContext,
  });

  return {
    coachPrefs,
    reach,
    aiResponseTimeoutMs,
    effectiveScope,
    snapshot,
    aboutMe,
    scheduleDoses,
    dosePlan,
    medicationNames,
    turnContext,
    workoutEvidence,
    labsAsked,
    systemPrompt,
    userPrompt,
    turnNotes,
  };
}
