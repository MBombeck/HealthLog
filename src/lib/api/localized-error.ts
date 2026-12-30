import { ApiError, readApiError } from "./api-fetch";
import { defaultErrorCodeForStatus } from "./default-error-codes";
import { translateCode } from "@/lib/i18n/translate-code";
import { aiFailureReasonKey } from "@/lib/ai/job-failure/types";

type Translate = (key: string) => string;

/**
 * Resolve an API envelope's stable error code through the locale catalog.
 * A refusal without a code of its own (a proxy's 429, an answer without the
 * envelope) is read by its status, the way the server labels one, so an
 * ended session or a rate limit is named as such. Unknown codes, network
 * failures, and non-API errors deliberately collapse to the caller's safe
 * domain fallback; server prose is never shown. An `ai.failure.<code>` reads
 * as the sentence Settings, AI has for that reason.
 */
export function localizedApiError(
  error: unknown,
  t: Translate,
  fallbackKey: string,
): string {
  const errorCode = !(error instanceof ApiError)
    ? null
    : typeof error.meta?.errorCode === "string"
      ? error.meta.errorCode
      : defaultErrorCodeForStatus(error.status);
  const reason = aiFailureReasonKey(errorCode);
  if (reason) return t(reason);
  return translateCode(t, "apiErrors", errorCode, fallbackKey);
}

/** {@link localizedApiError} for a refused raw `Response` (see `apiFetchRaw`). */
export async function localizedResponseError(
  res: Response,
  t: Translate,
  fallbackKey: string,
): Promise<string> {
  return localizedApiError(await readApiError(res), t, fallbackKey);
}

/**
 * A refused sign-in step (password, second factor, passkey). These refusals
 * mostly carry only their status's generic code, and here a 401 means a
 * wrong password or code, not an ended session, and a 429 a lockout of
 * several minutes. A code of the step's own keeps its sentence.
 */
export function localizedSignInError(
  error: unknown,
  t: Translate,
  fallbackKey: string,
): string {
  if (error instanceof ApiError) {
    const code = error.meta?.errorCode;
    const generic = typeof code !== "string" || code.startsWith("http.");
    if (generic && error.status === 429) return t("auth.signInRateLimited");
    if (generic && error.status === 401) return t(fallbackKey);
  }
  return localizedApiError(error, t, fallbackKey);
}

/**
 * A refused registration, profile claim or new password. Those routes word
 * their 422 in the reader's language (`src/lib/auth/account-refusal.ts`),
 * since the reason is one of some thirty and names what to change; any other
 * refusal is read by its code.
 */
export function localizedAccountRefusal(
  error: unknown,
  t: Translate,
  fallbackKey: string,
): string {
  return error instanceof ApiError && error.status === 422 && error.message
    ? error.message
    : localizedApiError(error, t, fallbackKey);
}
