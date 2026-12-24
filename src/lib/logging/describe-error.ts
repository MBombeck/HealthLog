import { redactSecrets } from "./redact";

/**
 * An error as text for the container log. `console.error(line, err)` prints
 * the object as it is: a Prisma validation error then carries the call's
 * arguments, health values and all, past the redaction every other way out
 * applies. Name, code, message, stack frames and what caused it, each
 * scrubbed on its own.
 */
export function describeError(error: unknown, depth = 0): string {
  if (!(error instanceof Error)) return redactSecrets(String(error));
  const { code } = error as { code?: unknown };
  const frames = (error.stack ?? "")
    .split("\n")
    .filter((line) => /^\s+at /.test(line));
  const inner =
    depth < 3
      ? [
          error.cause,
          ...(error instanceof AggregateError ? error.errors : []),
        ].filter((value) => value !== undefined)
      : [];
  return [
    `${error.name}${code === undefined ? "" : ` [${String(code)}]`}: ${redactSecrets(error.message)}`,
    ...frames,
    ...inner.map((value) => `caused by ${describeError(value, depth + 1)}`),
  ].join("\n");
}
