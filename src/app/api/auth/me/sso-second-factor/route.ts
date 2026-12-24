/**
 * PUT /api/auth/me/sso-second-factor
 *
 * The account's choice for its own second factor at single sign-on (#2066):
 * `PROVIDER` stops asking for it after an SSO sign-in, `APP` asks again.
 *
 * Gated by `requireFreshMfa(5 min, "second-factor")` either way: cookie-only
 * (a Bearer token never passes, and no elevation is taken), and the session
 * must have proved the account's own authenticator app or security key in
 * the last five minutes. An SSO sign-in alone never stamps that proof, so a
 * compromised identity provider cannot make the choice. Right after the
 * sign-in question the proof is seconds old.
 *
 * `PROVIDER` is refused (409 `auth.sso_factor.unavailable`) when the choice
 * is not open to the account: no SSO on the server, no linked identity, no
 * factor SSO asks for, or an MFA policy covering it.
 */
import type { NextRequest } from "next/server";
import {
  apiHandler,
  MFA_STEP_UP_MAX_AGE_SECONDS,
  requireFreshMfa,
} from "@/lib/api-handler";
import { apiError, apiSuccess, getClientIp } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { annotate } from "@/lib/logging/context";
import { prisma } from "@/lib/db";
import { ssoSecondFactorSchema } from "@/lib/validations/mfa";
import {
  recordSsoFactorChoice,
  SSO_CHOICE_USER_SELECT,
  ssoFactorChoiceAvailable,
} from "@/lib/auth/sso-second-factor";

export const dynamic = "force-dynamic";

export const PUT = apiHandler(async (request: NextRequest) => {
  const { user } = await requireFreshMfa(
    MFA_STEP_UP_MAX_AGE_SECONDS,
    "second-factor",
  );

  const parsed = await parseJsonBody(request, ssoSecondFactorSchema, {
    maxBytes: 1024,
    message: "Invalid request",
  });
  if (!parsed.ok) return parsed.error;
  const { choice, source } = parsed.data;

  const account = await prisma.user.findUnique({
    where: { id: user.id },
    select: SSO_CHOICE_USER_SELECT,
  });
  if (!account) return apiError("Not found", 404);

  const unavailable = () => {
    annotate({ action: { name: "auth.mfa.sso_choice.unavailable" } });
    return apiError("Not available for this account", 409, {
      errorCode: "auth.sso_factor.unavailable",
    });
  };
  if (choice === "PROVIDER" && !(await ssoFactorChoiceAvailable(account))) {
    return unavailable();
  }
  if (
    account.ssoSecondFactor !== choice &&
    !(await recordSsoFactorChoice(
      user.id,
      choice,
      source,
      getClientIp(request),
    ))
  ) {
    // The factor went between the check and the write.
    return unavailable();
  }
  annotate({
    action: { name: "auth.mfa.sso_choice" },
    meta: { choice: choice.toLowerCase(), source },
  });

  return apiSuccess({ choice });
});
