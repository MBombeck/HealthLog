/**
 * How the account routes (registration, claiming a profile, a changed or reset
 * password) say no: in the reader's language, in the envelope's `error`.
 *
 * The forms show that sentence as it comes (`localizedAccountRefusal`),
 * because the reason is one of some thirty and depends on the entry. Without
 * the wording here a person read "Validation failed" for a short password or
 * for an umlaut in the username.
 */
import type { NextResponse } from "next/server";
import type { ZodError } from "zod/v4";

import { apiError } from "@/lib/api-response";
import { checkPasswordStrength } from "@/lib/auth/password";
import type { Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { checkPasswordBreachIfEnabled } from "@/lib/password-breach-check";
import {
  MANAGED_USERNAME_PREFIX,
  PASSWORD_MIN_LENGTH,
} from "@/lib/validations/auth";

/** The sentence for the first entry the schema refused. */
export function accountFieldMessage(
  locale: Locale,
): (error: ZodError, body: unknown) => string {
  const { t } = getServerTranslator(locale);
  return (error, body) => {
    const issue = error.issues[0];
    const field = issue?.path[0];
    if (field === "username") {
      const username = (body as { username?: unknown } | null)?.username;
      return typeof username === "string" &&
        username.toLowerCase().startsWith(MANAGED_USERNAME_PREFIX)
        ? t("auth.claim.usernameReserved")
        : t("auth.usernameFormat");
    }
    if (
      (field === "password" || field === "newPassword") &&
      issue.code === "too_small"
    ) {
      return t("auth.passwordTooShort", { minLength: PASSWORD_MIN_LENGTH });
    }
    return t("apiErrors.http.invalid");
  };
}

/**
 * The refusal for a password that is easy to guess or known from a data
 * breach, or null when it may be set. The breach lookup fails open: an
 * unreachable service never blocks an account.
 */
export async function refuseUnfitPassword(
  password: string,
  userInputs: string[],
  locale: Locale,
): Promise<NextResponse | null> {
  const strength = checkPasswordStrength(password, userInputs, locale);
  if (!strength.isAcceptable) {
    return apiError(
      strength.feedback[0] ??
        getServerTranslator(locale).t("auth.passwordFeedback.fewWords"),
      422,
    );
  }
  const breach = await checkPasswordBreachIfEnabled(password);
  return breach?.breached
    ? apiError(getServerTranslator(locale).t("auth.passwordBreached"), 422)
    : null;
}
