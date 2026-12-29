/**
 * The `ai.failure.*` codes `POST /api/insights/generate` answers with: the
 * provider was reached, or waited on, and gave nothing usable. Any other
 * refusal is read by its status. Pure, for the route, the advisor hook and
 * its toast, so the route cannot send a code the client does not read.
 */
import {
  aiFailureErrorCode,
  type AiJobFailureCode,
} from "@/lib/ai/job-failure/types";

const BRIEFING_FAILURES = [
  "provider_empty",
  "provider_reasoning_only",
  "provider_timeout",
] as const satisfies readonly AiJobFailureCode[];

export type BriefingFailureCode = (typeof BRIEFING_FAILURES)[number];

export function isBriefingFailureCode(
  value: string | null | undefined,
): value is BriefingFailureCode {
  return (BRIEFING_FAILURES as readonly string[]).includes(value ?? "");
}

/** The `meta.errorCode` the route sends for one of these reasons. */
export function briefingFailureErrorCode(code: BriefingFailureCode): string {
  return aiFailureErrorCode(code);
}
