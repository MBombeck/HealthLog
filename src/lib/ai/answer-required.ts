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
import type { AIProvider, CompletionParams, CompletionResult } from "./types";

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

function required(
  provider: AIProvider,
  result: CompletionResult,
): CompletionResult {
  if (isAnswerless(result.content, result.toolCalls)) {
    throw answerlessError(provider.type, result.tokensUsed ?? null);
  }
  return result;
}

/**
 * Refuse an answerless reply on every completion call of `provider`. Mutates
 * and returns the instance like `bindResponseTimeout`, keeps the
 * enumerability of what it replaces, and does nothing the second time.
 */
export function bindAnswerRequired<P extends AIProvider>(provider: P): P {
  const target = provider as P & { [BOUND]?: true };
  if (target[BOUND]) return provider;
  Object.defineProperty(target, BOUND, { value: true });
  const enumerable = (name: string) =>
    Object.getOwnPropertyDescriptor(target, name)?.enumerable ?? false;

  // A client's own repeat (`this.generateCompletion(params, hops)`) passes
  // its request budget; it is handed on untouched.
  const complete = provider.generateCompletion.bind(provider) as (
    params: CompletionParams,
    ...rest: unknown[]
  ) => Promise<CompletionResult>;
  Object.defineProperty(target, "generateCompletion", {
    configurable: true,
    writable: true,
    enumerable: enumerable("generateCompletion"),
    value: async (params: CompletionParams, ...rest: unknown[]) =>
      required(provider, await complete(params, ...rest)),
  });

  if (provider.generateCompletionStream) {
    const stream = provider.generateCompletionStream.bind(provider);
    Object.defineProperty(target, "generateCompletionStream", {
      configurable: true,
      writable: true,
      enumerable: enumerable("generateCompletionStream"),
      value: async (
        params: CompletionParams,
        onDelta: (delta: string) => void,
      ) => required(provider, await stream(params, onDelta)),
    });
  }
  return provider;
}
