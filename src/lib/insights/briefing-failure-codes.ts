/**
 * The `ai.failure.*` codes `POST /api/insights/generate` answers with: the
 * provider was reached, or waited on, and gave nothing usable. Any other
 * refusal is read by its status. Pure, for the advisor hook and its toast.
 */
import type { AiJobFailureCode } from "@/lib/ai/job-failure/types";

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
