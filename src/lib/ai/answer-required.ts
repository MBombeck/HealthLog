/**
 * #2159 — a model reply with no answer is an error, on every provider.
 *
 * Each client checked for an empty reply its own way, and only one of them
 * read a reply of whitespace alone as empty. A reply of `"\n\n"` (a local
 * model that sends nothing but line breaks after its `</think>`) passed the
 * other three as an answer: the Coach showed an empty bubble and an insight
 * stored blanks.
 *
 * So the rule is one predicate (`isAnswerless`), which every client uses for
 * its own answerless handling (a repeat without reasoning, the reply's
 * `kind`), and one binder (`bindAnswerRequired`), which every resolver in
 * `provider.ts` and the guardian chain wrap around the instance they hand
 * out. Whatever a client lets through, the call site never receives a blank
 * reply: it receives the `empty_response` failure the Coach shows as
 * `coach.provider.empty` and the chain, the job reporter and the briefing
 * marker already classify.
 */
import { aroundCompletionCalls } from "./completion-wrap";
import type { AIProvider } from "./types";

/** True for a reply with no answer: no visible text and no tool call. */
export function isAnswerless(
  content: string | null | undefined,
  toolCalls?: readonly unknown[] | null,
): boolean {
  return !(content ?? "").trim() && !(toolCalls && toolCalls.length > 0);
}

/** The failure an answerless reply raises: the shape every client throws. */
export function answerlessError(
  upstream: string,
  tokensUsed: number | null = null,
  label: string = upstream,
): Error {
  return Object.assign(new Error(`${label} returned empty content`), {
    httpStatus: 0,
    kind: "empty_response",
    upstream,
    ...(tokensUsed !== null ? { tokensUsed } : {}),
  });
}

const BOUND = Symbol("ai.answer.required");

/**
 * Refuse an answerless reply on every completion call of `provider`, streamed
 * or not. Mutates and returns the instance like `bindResponseTimeout`; a
 * client's own repeat inside a call passes through untouched
 * (`aroundCompletionCalls`), and the call it belongs to is checked.
 */
export function bindAnswerRequired<P extends AIProvider>(provider: P): P {
  return aroundCompletionCalls(provider, BOUND, async (call) => {
    const result = await call();
    if (isAnswerless(result.content, result.toolCalls)) {
      throw answerlessError(provider.type, result.tokensUsed ?? null);
    }
    return result;
  });
}
