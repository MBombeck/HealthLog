import { redactSecrets } from "@/lib/logging/redact";

/** Longest provider message passed on. */
const PROVIDER_MESSAGE_MAX = 300;

/**
 * The `message` of a provider's error body, sanitised: secrets redacted,
 * whitespace collapsed, capped. OpenAI and most compatible hosts answer
 * `{"error":{"message":…}}`; Gemini's OpenAI-compatible endpoint wraps the
 * same object in an array. A body excerpt cut short of valid JSON still
 * yields its first `"message"` string. Anything else yields null.
 */
export function providerMessageOf(
  bodyExcerpt: string | undefined,
): string | null {
  if (!bodyExcerpt) return null;
  let message: unknown = null;
  try {
    const parsed: unknown = JSON.parse(bodyExcerpt);
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    const error = (first as { error?: unknown } | null)?.error;
    message =
      typeof error === "string"
        ? error
        : (error as { message?: unknown } | null)?.message;
  } catch {
    message = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(bodyExcerpt)?.[1];
  }
  if (typeof message !== "string") return null;
  const clean = redactSecrets(message)
    // A Google API key, and any other long opaque token a host might echo.
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED]")
    .replace(/[A-Za-z0-9_-]{40,}/g, "[REDACTED]")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return null;
  return clean.length > PROVIDER_MESSAGE_MAX
    ? `${clean.slice(0, PROVIDER_MESSAGE_MAX - 1)}…`
    : clean;
}
