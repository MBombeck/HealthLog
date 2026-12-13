import { apiPut } from "@/lib/api/api-fetch";

/**
 * Store the answer to the sign-in question. Sent seconds after the factor
 * step stamped the session, so the fresh-factor gate passes without the
 * re-proof dialog; a refusal is swallowed, because the session is open
 * either way and an unanswered question comes back once.
 */
export async function saveSsoFactorChoiceAtSignIn(
  choice: "APP" | "PROVIDER",
): Promise<void> {
  try {
    await apiPut("/api/auth/me/sso-second-factor", {
      choice,
      source: "sign_in",
    });
  } catch {
    // Nothing to show: the sign-in finishes regardless.
  }
}
