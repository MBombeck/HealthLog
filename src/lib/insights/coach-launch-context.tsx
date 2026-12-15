"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import type { CoachScopeSource, CoachScopeWindow } from "@/lib/ai/coach/types";

/**
 * v1.4.27 — Coach launch context.
 *
 * Until v1.4.27 the Coach drawer was mounted inline on
 * `/insights/page.tsx` body, which meant navigating to a routed
 * sub-page (`/insights/blood-pressure`, etc.) unmounted the drawer and
 * removed every entry point to the Coach. The audit + Decision F
 * promoted the drawer up to `/insights/layout.tsx` so every routed
 * Insights surface can launch it.
 *
 * Shape:
 *   - `<CoachLaunchProvider>` owns the drawer's open / prefill state
 *     and renders the children beneath the launch surface.
 *   - `useCoachLaunch()` returns `{ open, askCoach, setOpen, prefill }`
 *     so any descendant can open the drawer with an optional prefill
 *     string (the hero-strip suggested-prompt chips feed prefills;
 *     the sticky `<CoachLaunchButton>` opens without one).
 *
 * The provider is intentionally tiny — the actual drawer mount sits
 * next to it in the layout, reading the same state via the hook.
 */
export interface CoachLaunchScope {
  /**
   * Optional metric the user is looking at when they open the Coach.
   *
   * v1.4.28 — narrowed from `string` to the
   * `CoachScopeSource` union so call sites cannot drift to a free-form
   * label that the sources rail then silently ignores. Adding a new
   * Apple-Health source to the rail (the union already covers the
   * v1.4.23 additions) automatically widens the allowed values here.
   *
   * v1.21.0 — now LIVE: the scope threads through the drawer
   * into the chat request so a conversation opened from a metric surface
   * or an insight card is pre-narrowed to the relevant source(s). The
   * `void scope` discard is gone.
   */
  metric?: CoachScopeSource;
  /**
   * Optional extra sources to include alongside `metric` — a correlation
   * card spanning two metrics (e.g. weight × pulse) seeds both so the
   * snapshot the Coach reads covers the relationship the card describes.
   */
  also?: CoachScopeSource[];
  /**
   * Optional day-window the conversation should anchor on. Defaults to
   * the chat route's own `last30days` when omitted.
   */
  window?: CoachScopeWindow;
}

export type CoachCloseIntent = "dismiss" | "navigate";

/**
 * What the page on screen hands the floating button: a metric scope with its
 * seed question (a metric page), or the one workout the page shows. A page
 * that registers one gets a fresh conversation with it from the button; a
 * page without one leaves the button on its default target.
 */
export interface CoachPageContext {
  scope?: CoachLaunchScope | null;
  prefill?: string | null;
  workoutId?: string | null;
}

interface CoachLaunchValue {
  /** Whether the Coach drawer is currently open. */
  open: boolean;
  /** Why the most recent drawer close happened, or null while it is open. */
  closeIntent: CoachCloseIntent | null;
  /** Current prefill string (or null when the next open should start blank). */
  prefill: string | null;
  /**
   * When true, the opened conversation auto-sends the prefill as its first
   * turn (exactly once), so a card's "ask about this" hand-off lands the
   * answer directly instead of only seeding the composer. Cleared on close.
   */
  autoSend: boolean;
  /**
   * Scope the next/open conversation is narrowed to (or null for the
   * default all-source snapshot). Set by `askCoach(prefill, scope)`, or
   * inherited from the page's ambient scope when the FAB opens without an
   * explicit one. `<LayoutCoachMount>` forwards it to the drawer.
   */
  scope: CoachLaunchScope | null;
  /**
   * v1.28.52 (Documents R3) — the stored document a fresh drawer chat is
   * scoped to, or null for a health chat. Set by `askCoach(..., documentId)`
   * from the vault detail sheet's "Ask the Coach" action so the conversation
   * opens in the SIDE DRAWER (not a full-page nav) pre-scoped to the document.
   * `<LayoutCoachMount>` forwards it to the drawer as `initialDocumentId`, and
   * every doc turn still routes through the hardened fenced endpoint inside
   * `<CoachConversation>`. Cleared on close alongside `prefill` / `scope`.
   */
  documentId: string | null;
  /**
   * v1.31.0 — the workout a fresh conversation is scoped to, or null. Set by
   * `askCoach(..., workoutId)` from the workout-detail "Ask why" action so the
   * first turn carries ONE bounded, numbers-only evidence section about that
   * session. Unlike `documentId` this does NOT route through the hardened
   * fenced endpoint: a workout row is the user's own structured sensor record,
   * and the server projection admits no free text (see `workout-evidence.ts`).
   * Cleared on close alongside `prefill` / `scope` / `documentId`.
   */
  workoutId: string | null;
  /**
   * Open the drawer with an optional prefill + scope hint. When `autoSend`
   * is true the prefill is dispatched as the conversation's first turn
   * automatically (used by the assessment hand-off). `documentId` scopes the
   * opened conversation to a stored document (vault "Ask the Coach");
   * `workoutId` scopes it to one workout (workout-detail "Ask why").
   */
  askCoach: (
    prefill?: string | null,
    scope?: CoachLaunchScope,
    autoSend?: boolean,
    documentId?: string | null,
    workoutId?: string | null,
  ) => void;
  /**
   * Register the page context (see `CoachPageContext`) so the global FAB,
   * which calls `askCoach()` with no args, opens the Coach with it. Returns a
   * cleanup that lifts the context; a page calls it from an effect so the
   * context lifts when the user navigates away.
   */
  registerContext: (context: CoachPageContext) => () => void;
  /** Whether the page on screen has registered a context. */
  hasPageContext: () => boolean;
  /**
   * Hear when a page registers or lifts its context, for a reader that
   * renders from `hasPageContext` (`useSyncExternalStore`). Returns the
   * unsubscribe.
   */
  subscribePageContext: (onChange: () => void) => () => void;
  /**
   * Direct setter for the drawer's controlled open state. Navigation actions
   * identify themselves so the originating surface can preserve its return
   * entry; Sheet dismissals use the default `dismiss` intent.
   */
  setOpen: (next: boolean, closeIntent?: CoachCloseIntent) => void;
}

/**
 * Pure derivation of the open-state a single `askCoach(...)` call produces,
 * factored out of the provider so the precedence rules (explicit arg vs.
 * ambient scope, auto-send gating, document scoping) are unit-testable without
 * simulating React state. The provider applies the result field-by-field.
 */
export interface ResolvedLaunchState {
  prefill: string | null;
  scope: CoachLaunchScope | null;
  documentId: string | null;
  workoutId: string | null;
  autoSend: boolean;
}

export function resolveLaunchState(input: {
  nextPrefill?: string | null;
  nextScope?: CoachLaunchScope;
  nextAutoSend?: boolean;
  nextDocumentId?: string | null;
  nextWorkoutId?: string | null;
  ambientScope: CoachLaunchScope | null;
  ambientPrefill: string | null;
  ambientWorkoutId?: string | null;
}): ResolvedLaunchState {
  // An explicit scope (insight card, metric-card affordance) wins; otherwise
  // inherit the metric page's ambient scope. The composer seed follows the
  // same precedence: explicit prefill, else the ambient page opener.
  const usingAmbientScope = input.nextScope === undefined;
  return {
    scope: input.nextScope ?? input.ambientScope ?? null,
    prefill:
      input.nextPrefill ??
      (usingAmbientScope ? input.ambientPrefill : null) ??
      null,
    // Auto-send only applies when an explicit prefill is given (a card
    // hand-off), never for an ambient/blank open.
    autoSend: Boolean(input.nextAutoSend) && Boolean(input.nextPrefill),
    // A document scope is always explicit (the vault "Ask the Coach" action);
    // it is never inherited from ambient page state.
    documentId: input.nextDocumentId ?? null,
    // The workout scope is explicit, or the workout page's own context on a
    // plain open. A card naming its own scope or a document drops it.
    workoutId:
      input.nextWorkoutId ??
      (usingAmbientScope && !input.nextDocumentId
        ? input.ambientWorkoutId
        : null) ??
      null,
  };
}

const CoachLaunchContext = createContext<CoachLaunchValue | null>(null);

export interface CoachLaunchProviderProps {
  children: ReactNode;
}

/**
 * Owns the drawer's launch state — and publishes it only where a drawer
 * exists to receive it.
 *
 * v1.36.x — the shell stopped mounting `<LayoutCoachMount>` inside somebody
 * else's record, and this provider kept answering: `askCoach()` set an open
 * flag that nothing was reading, so every per-page Coach entry point became a
 * button that did nothing at all. A control that errors tells a person where
 * they stand; one that silently does nothing tells them the product is
 * broken.
 *
 * The gate lives here, on the publisher, rather than in `useCoachLaunch()`.
 * Six components read this context and five already treat `null` as "no Coach
 * here", so withholding the value fixes all of them at once and a seventh
 * inherits the rule. Putting it in the hook instead would drag the account
 * query into every one of those components for an answer that is the same in
 * all of them.
 *
 * Nothing is taken away by this: `/insights` and `/coach` are not
 * shared-record destinations, so the Coach is outside what sharing covers to
 * begin with.
 */
export function CoachLaunchProvider({ children }: CoachLaunchProviderProps) {
  const { inSharedRecord } = useRecordCapabilities();
  const [open, setOpen] = useState<boolean>(false);
  const [closeIntent, setCloseIntent] = useState<CoachCloseIntent | null>(null);
  const [prefill, setPrefill] = useState<string | null>(null);
  // Whether the next open auto-sends its prefill as the first turn.
  const [autoSend, setAutoSend] = useState<boolean>(false);
  // Scope the open conversation is narrowed to. `null` → default snapshot.
  const [scope, setScope] = useState<CoachLaunchScope | null>(null);
  // Stored-document scope of the open conversation. `null` → health chat.
  const [documentId, setDocumentId] = useState<string | null>(null);
  // Workout scope of the open conversation. `null` → no workout section.
  const [workoutId, setWorkoutId] = useState<string | null>(null);
  // The context of the page currently on screen. The FAB's `askCoach()` (no
  // args) falls back to it. A ref, not state — registering must not
  // re-render the provider's subtree.
  const ambientRef = useRef<CoachPageContext | null>(null);

  const askCoach = useCallback(
    (
      nextPrefill?: string | null,
      nextScope?: CoachLaunchScope,
      nextAutoSend?: boolean,
      nextDocumentId?: string | null,
      nextWorkoutId?: string | null,
    ) => {
      // v1.21.0 — scope is live; v1.28.52 — document scope threads
      // through so the vault "Ask the Coach" action opens the drawer scoped to
      // the document instead of a full-page nav. Precedence lives in the pure
      // `resolveLaunchState` helper so the rules stay unit-testable.
      const resolved = resolveLaunchState({
        nextPrefill,
        nextScope,
        nextAutoSend,
        nextDocumentId,
        nextWorkoutId,
        ambientScope: ambientRef.current?.scope ?? null,
        ambientPrefill: ambientRef.current?.prefill ?? null,
        ambientWorkoutId: ambientRef.current?.workoutId ?? null,
      });
      setScope(resolved.scope);
      setPrefill(resolved.prefill);
      setAutoSend(resolved.autoSend);
      setDocumentId(resolved.documentId);
      setWorkoutId(resolved.workoutId);
      setCloseIntent(null);
      setOpen(true);
    },
    [],
  );

  // Who renders from the context (the launcher's label). Only they re-render
  // when it changes, never the provider's subtree.
  const contextListenersRef = useRef(new Set<() => void>());
  const registerContext = useCallback((next: CoachPageContext) => {
    ambientRef.current = next;
    for (const onChange of contextListenersRef.current) onChange();
    return () => {
      // Only clear if this registration is still the active one — guards
      // against a fast route change where the next page registers before
      // the previous page's cleanup runs.
      if (ambientRef.current !== next) return;
      ambientRef.current = null;
      for (const onChange of contextListenersRef.current) onChange();
    };
  }, []);
  const hasPageContext = useCallback(() => ambientRef.current !== null, []);
  const subscribePageContext = useCallback((onChange: () => void) => {
    contextListenersRef.current.add(onChange);
    return () => {
      contextListenersRef.current.delete(onChange);
    };
  }, []);

  const handleSetOpen = useCallback(
    (next: boolean, nextCloseIntent: CoachCloseIntent = "dismiss") => {
      setOpen(next);
      setCloseIntent(next ? null : nextCloseIntent);
      if (!next) {
        // Drop the prefill + scope + document + workout + auto-send on close so
        // the next open starts clean.
        setPrefill(null);
        setScope(null);
        setAutoSend(false);
        setDocumentId(null);
        setWorkoutId(null);
      }
    },
    [],
  );

  const value = useMemo<CoachLaunchValue | null>(
    () =>
      inSharedRecord
        ? null
        : {
            open,
            closeIntent,
            prefill,
            autoSend,
            scope,
            documentId,
            workoutId,
            askCoach,
            registerContext,
            hasPageContext,
            subscribePageContext,
            setOpen: handleSetOpen,
          },
    [
      inSharedRecord,
      closeIntent,
      open,
      prefill,
      autoSend,
      scope,
      documentId,
      workoutId,
      askCoach,
      registerContext,
      hasPageContext,
      subscribePageContext,
      handleSetOpen,
    ],
  );

  return (
    <CoachLaunchContext.Provider value={value}>
      {children}
    </CoachLaunchContext.Provider>
  );
}

/**
 * Read the Coach launch context. Returns `null` when called outside a
 * `<CoachLaunchProvider>` so consumer components can degrade gracefully
 * (e.g. the hero strip's "Ask the coach" action stays disabled until
 * the provider mounts).
 *
 * v1.36.x — also `null` inside somebody else's record, and by the same
 * mechanism: the provider publishes nothing there (see its own docblock), so
 * every consumer's existing `if (!launch) return null` becomes right without
 * being told. Kept as a plain context read on purpose — the answer is decided
 * once, in the provider, rather than by a hook that six components call.
 */
export function useCoachLaunch(): CoachLaunchValue | null {
  return useContext(CoachLaunchContext);
}
