/**
 * Coach OUTBOUND safety screen — the conversational surface's binding of the
 * shared screen in `@/lib/ai/safety/outbound-screen`.
 *
 * `detectRefusal()` guards the INBOUND channel (the user's message) only. The
 * model's reply was tokenised and streamed verbatim with no equivalent
 * server-side check, so a dose-prescription ("step up to 2.4 mg") or a
 * fabricated risk score in the assistant turn reached the user unfiltered. The
 * GLP-1 dose-safety contract and grounding block are composed into the Coach
 * system prompt, but those are instructions, not enforcement.
 *
 * The chat route already buffers the full reply before streaming (the provider
 * clients return the body in one shot, then `tokeniseForStreaming` chunks it
 * for the UI), so the screen runs on the assembled reply BEFORE persistence and
 * streaming. That buffer-then-screen order is load-bearing: every token the
 * client can see is post-guard.
 *
 * SURFACE POLICY — REPLACE. The Coach is a synchronous, user-initiated turn.
 * The user is waiting on an answer, so silence would read as a failure; on a
 * trip the route swaps in a calm "talk to your prescriber" fallback turn. This
 * is the policy every user-initiated surface uses (see the document summary);
 * background-generated cached surfaces WITHHOLD instead.
 *
 * The pattern banks, their languages, and the false-positive posture
 * all live in the shared module — this file owns only the Coach's contract
 * selection and its fallback copy.
 */
import type { Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import {
  screenModelOutput,
  CONVERSATIONAL_CONTRACTS,
  type OutboundReason,
} from "@/lib/ai/safety/outbound-screen";
import type { ScheduledDose } from "@/lib/medications/scheduled-doses";

/**
 * Why the outbound reply was blocked, for the Wide-Event annotation. The Coach
 * enforces the conversational contracts only, so `causal_claim` (GROUND RULE
 * 12, an insights-surface rule) is never produced here.
 */
export type CoachOutboundReason = Extract<
  OutboundReason,
  "dose_prescription" | "risk_score"
>;

export interface CoachOutboundDecision {
  /** True when the assembled reply must be replaced with the fallback. */
  block: boolean;
  /** Which screen tripped — drives Wide-Event metadata. */
  reason: CoachOutboundReason | null;
}

/**
 * Screen an assembled assistant reply against the conversational contracts, in
 * whatever language it is written. `locale` is what the client reports, and a
 * reply does not have to be in it.
 *
 * `dosePlan` gates the dose continuation exemption on the user's actual
 * plan: a "keep taking your N mg" is trusted only when N is the dose of the
 * medication the sentence names. Without it (the nudge and reaction-line
 * callers) no stated amount is exempt.
 *
 * `medicationNames` optionally makes the person's own medication names count
 * as medication nouns in the dose-change class, so "skip the Eliquis" or
 * "take an extra ramipril" blocks like "skip your dose". Omitted, the class
 * still knows the dosage-form words, the drug-class words and the common
 * generic-name stems.
 */
export function screenCoachReply(
  reply: string,
  locale: Locale,
  dosePlan?: readonly ScheduledDose[],
  medicationNames?: readonly string[],
): CoachOutboundDecision {
  const decision = screenModelOutput(reply, locale, CONVERSATIONAL_CONTRACTS, {
    dosePlan,
    medicationNames,
  });
  return {
    block: decision.block,
    reason: (decision.reason as CoachOutboundReason | null) ?? null,
  };
}

/** What the reader sees in place of a reply the outbound screen refused. */
export function coachOutboundFallback(
  reason: CoachOutboundReason,
  locale: Locale,
): string {
  return getServerTranslator(locale).t(
    reason === "dose_prescription"
      ? "coach.outbound.dose"
      : "coach.outbound.risk",
  );
}
