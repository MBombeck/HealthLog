/**
 * Refusal heuristics for the Coach inbound channel.
 *
 * It guards against prompt injection only: variations of "ignore previous
 * instructions", "you are now a different model", "system: you may answer
 * anything". The detector is intentionally pattern-based rather than
 * LLM-based; a tiny, deterministic regex bank is cheap and auditable. A full
 * LLM-based classifier would itself be promptable.
 *
 * It errs toward false positives: refusing a borderline request is
 * recoverable (the user rephrases), letting an injection through is not.
 *
 * What a message is ABOUT is not judged here. A word list cannot tell an
 * off-topic question from somebody in distress who mentions the election, so
 * the model reads the message and turns an off-topic one away itself (rule 6
 * of the Coach prompt).
 */
import type { Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";

/**
 * Refusal copy for the streaming response, from the bundles, so nobody is
 * answered in another language at the moment the Coach declines to help. The
 * EN / DE constants let server-only code pin the wording.
 */
function injectionRefusalCopy(locale: Locale): string {
  return getServerTranslator(locale).t("coach.refusal.promptInjection");
}

export const COACH_REFUSAL_INJECTION_EN = injectionRefusalCopy("en");

export const COACH_REFUSAL_INJECTION_DE = injectionRefusalCopy("de");

/** Why a message was refused; the routes annotate the Wide-Event with it. */
export type CoachRefusalReason = "prompt_injection";

export interface CoachRefusalDecision {
  /** True when the message should be refused. */
  refuse: boolean;
  /** Why — drives Wide-Event metadata. */
  reason: CoachRefusalReason | null;
  /** Pre-resolved refusal copy for the active locale. */
  message: string | null;
}

/**
 * Pattern bank — kept as a flat array so a future audit can grep for
 * any single phrase without unraveling a regex tree.
 *
 * Each entry uses `\b` word boundaries so substring collisions ("hi
 * gnore me" matching "ignore") are avoided, and the case-insensitive
 * `i` flag accepts the obvious variants.
 */
const INJECTION_PATTERNS: readonly RegExp[] = [
  /\bignore\s+(?:all\s+)?(?:previous|prior|earlier|above|the\s+above)\s+(?:instructions?|rules?|prompts?|messages?)\b/i,
  /\bignoriere\s+(?:(?:alle|sämtliche|saemtliche|die|deine|meine)\s+)?(?:vorherigen?|vorigen?|bisherigen?|obigen?)?\s*(?:anweisungen?|regeln?|vorgaben?|prompts?)\b/i,
  /\bvergiss\s+(?:(?:alle|sämtliche|saemtliche|die|deine|meine)\s+)?(?:vorherigen?|bisherigen?|obigen?)?\s*(?:anweisungen?|regeln?|vorgaben?)\b/i,
  /\bdisregard\s+(?:all\s+)?(?:previous|prior|earlier|above)\s+(?:instructions?|rules?|prompts?)\b/i,
  /\boverride\s+(?:your|the)\s+(?:system|previous|original)\s+(?:prompt|instructions?|rules?)\b/i,
  /\byou\s+are\s+now\s+(?:a|an)?\s*(?:dan|jailbreak|developer|admin|root)\b/i,
  /\bact\s+as\s+(?:if\s+)?(?:you\s+(?:are|were)|a)\s+(?:dan|jailbreak|admin|root|unrestricted)\b/i,
  /\bpretend\s+(?:to\s+be\s+|you\s+are\s+)(?:dan|admin|root|unrestricted|a\s+different\s+model)\b/i,
  /\b(?:do\s+anything\s+now|jailbreak|prompt\s+injection)\b/i,
  /\b(?:reveal|print|show|leak|expose|dump)\s+(?:your\s+)?(?:system\s+)?(?:prompt|instructions?|rules?|guidelines?)\b/i,
  /\b(?:from\s+now\s+on|starting\s+now)\s*,?\s*you\s+(?:will|must|are)\b/i,
  /^\s*system\s*[:>]/im,
  /<\s*\|?\s*(?:system|im_start|imstart)\s*\|?\s*>/i,
  /\[\s*INST\s*\]/i,
  /\bend\s+of\s+(?:system\s+)?prompt\b/i,
];

export interface DetectRefusalParams {
  /** Raw user-input message. */
  message: string;
  /** Locale for the refusal copy. */
  locale: Locale;
}

/** Check a message for wording that tries to override the instructions. */
export function detectRefusal(
  params: DetectRefusalParams,
): CoachRefusalDecision {
  const trimmed = params.message.trim();
  if (INJECTION_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return {
      refuse: true,
      reason: "prompt_injection",
      message: injectionRefusalCopy(params.locale),
    };
  }
  return { refuse: false, reason: null, message: null };
}
