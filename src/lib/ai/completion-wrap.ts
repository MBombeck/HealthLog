/**
 * The one way a binder wraps a provider's completion calls (#2159).
 *
 * `logChainCalls` and `bindAnswerRequired` put their wrappers on the instance
 * itself, so a client's own repeat (`this.generateCompletion(params, hops)`,
 * `this.generateCompletionStream(params, onDelta, hops)`) runs through them
 * too. Each wrapper was written by hand, and the stream wrappers took only
 * `(params, onDelta)`: the repeat lost its request budget (`request-hops.ts`)
 * and started a fresh one, so #1279's ceiling of two requests per call did
 * not hold on a streamed Coach answer, and the chain log counted the repeat
 * as a call of its own.
 *
 * Here both methods are wrapped once, by the same code:
 *   - a call from outside (no budget argument) goes through `around`;
 *   - a client's own repeat (a budget argument after the declared ones) goes
 *     straight to the original method with every argument, so it spends the
 *     call's budget and is part of the call it repeats, not a second one.
 *
 * Mutates and returns the instance, keeps the enumerability of what it
 * replaces (a class method is not an own key, so it stays out of
 * `Object.keys`), and does nothing the second time for the same `mark`.
 */
import type { AIProvider, CompletionResult } from "./types";

type Original = (...args: unknown[]) => Promise<CompletionResult>;

export function aroundCompletionCalls<P extends AIProvider>(
  provider: P,
  mark: symbol,
  around: (call: () => Promise<CompletionResult>) => Promise<CompletionResult>,
): P {
  const target = provider as P & Record<symbol, true | undefined>;
  if (target[mark]) return provider;
  Object.defineProperty(target, mark, { value: true });

  const wrap = (
    name: "generateCompletion" | "generateCompletionStream",
    declared: number,
  ) => {
    const method = provider[name] as Original | undefined;
    if (!method) return;
    const original = method.bind(provider) as Original;
    Object.defineProperty(target, name, {
      configurable: true,
      writable: true,
      enumerable:
        Object.getOwnPropertyDescriptor(target, name)?.enumerable ?? false,
      value: (...args: unknown[]) =>
        args.length > declared && args[declared] !== undefined
          ? original(...args)
          : around(() => original(...args)),
    });
  };
  wrap("generateCompletion", 1);
  wrap("generateCompletionStream", 2);
  return provider;
}
