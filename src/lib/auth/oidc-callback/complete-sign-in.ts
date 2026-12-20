/**
 * The three ways an SSO sign-in ends once its account is known
 * (`GET /api/auth/oidc/callback`): this app's own second factor, a native
 * handoff code, or a web session. The callback turns each into its
 * redirect.
 */
import { prisma } from "@/lib/db";
import type { User } from "@/generated/prisma/client";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import { createSession } from "@/lib/auth/session";
import { recordSignInDevice } from "@/lib/auth/login-alert";
import { createMfaChallenge } from "@/lib/auth/mfa/challenge";
import { syncMfaEnrollCookie } from "@/lib/auth/mfa-enrollment";
import { mintNativeHandoff } from "@/lib/auth/oidc-native-handoff";
import { skipsOwnFactorAtSso } from "@/lib/auth/sso-second-factor";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

export type MfaMethod = "totp" | "recovery" | "webauthn";

/**
 * What an SSO sign-in asks next: the account's own factor (`challenge`),
 * nothing because it has none (`none`), or nothing because the account chose
 * to rely on its identity provider's second step (`provider`).
 */
export type OidcSecondFactorStep =
  | { kind: "challenge"; ticket: string; methods: MfaMethod[] }
  | { kind: "none" }
  | { kind: "provider" };

/**
 * OIDC is a DELEGATED factor: it proves the IdP authenticated someone, but it
 * never substitutes for this app's own second factor on its own. An account
 * with a confirmed TOTP secret or a registered security key gets the same MFA
 * challenge step password login gets: no session is minted, and the
 * single-use ticket goes to the login page (web) or the custom scheme
 * (native), which render the same challenge UI and complete at
 * `/api/auth/mfa/verify`. (The trusted-device skip cannot apply on this
 * path: its cookie is SameSite=Strict, which the browser withholds on an
 * IdP-initiated redirect chain.)
 *
 * The one exception is the account's own, proven choice
 * (`User.ssoSecondFactor = PROVIDER`, see `sso-second-factor.ts`), honoured
 * only on a web sign-in and only while no MFA policy covers the account. The factor stays enrolled and
 * the session is minted without `mfaVerifiedAt`, so every step-up still asks
 * for it.
 */
export async function startOidcSecondFactor(
  user: User,
  ip: string,
  native: boolean,
): Promise<OidcSecondFactorStep> {
  const hasTotp = Boolean(user.totpConfirmedAt);
  const webauthnKeyCount = await prisma.webauthnMfaCredential.count({
    where: { userId: user.id },
  });
  const hasWebauthn = webauthnKeyCount > 0;
  if (!hasTotp && !hasWebauthn) return { kind: "none" };

  // Web only. A native sign-in ends in a wildcard token pair, and a token is
  // its own recent proof on some routes (a share link), so skipping the factor
  // there would hand those to the provider alone.
  if (!native && (await skipsOwnFactorAtSso(user))) {
    annotate({
      action: { name: "auth.mfa.sso_skipped" },
      meta: { mfa_required: false, second_factor: "provider" },
    });
    return { kind: "provider" };
  }

  const challenge = await createMfaChallenge(user.id, "login.oidc");
  const methods: MfaMethod[] = [];
  if (hasTotp) methods.push("totp", "recovery");
  if (hasWebauthn) methods.push("webauthn");
  await auditLog("auth.mfa.challenge", {
    userId: user.id,
    ipAddress: ip,
    details: { source: native ? "login.oidc.native" : "login.oidc" },
  });
  annotate({
    action: { name: "auth.mfa.challenge" },
    meta: { mfa_required: true },
  });
  return { kind: "challenge", ticket: challenge.ticket, methods };
}

/**
 * The audit detail an SSO sign-in carries when the account's own factor was
 * skipped by its choice, so an operator sees which sign-ins were single-step.
 */
function secondFactorDetail(
  step: OidcSecondFactorStep["kind"] | undefined,
): Record<string, unknown> | undefined {
  return step === "provider" ? { second_factor: "provider" } : undefined;
}

/**
 * Native, no MFA: a one-time handoff code for the app. NO session and NO
 * cookie are minted here: the app exchanges the code at
 * `POST /api/auth/oidc/native/token` for the native bundle. The app's S256
 * challenge (bound at login, tamper-authenticated in the state blob) locks
 * the code to the app instance that started the flow. The session and
 * device are recorded at the exchange via `finishLogin`, not here.
 */
export async function mintOidcNativeHandoff(input: {
  userId: string;
  appCodeChallenge: string;
  ip: string;
  userAgent: string | null;
}): Promise<string> {
  const { code } = await mintNativeHandoff({
    userId: input.userId,
    appCodeChallenge: input.appCodeChallenge,
    ipAddress: input.ip,
    userAgent: input.userAgent,
  });
  await auditLog("auth.oidc.native.handoff_minted", {
    userId: input.userId,
    ipAddress: input.ip,
  });
  annotate({ action: { name: "auth.oidc.native.handoff_minted" } });
  return code;
}

/** A web sign-in without a second factor: the session and its ledger row. */
export async function openOidcSession(
  user: User,
  ip: string,
  userAgent: string | null,
  secondFactor?: OidcSecondFactorStep["kind"],
): Promise<void> {
  // Parity with password login: the admin-enforced-MFA hint cookie sends a
  // single-factor account into forced enrollment after sign-in.
  await syncMfaEnrollCookie(user.id, user);

  // The 5th argument stays null: OIDC is a delegated factor, so an SSO
  // session must never satisfy `requireFreshMfa` step-up (MFA disable,
  // encryption-key rotation, encrypted export, account deletion), the same
  // treatment a trusted-device login gets.
  await createSession(
    user.id,
    user.onboardingCompletedAt === null,
    ip,
    userAgent,
    null,
  );

  fireAndForget(() => recordSignInDevice({ userId: user.id, ip, userAgent }), {
    action: "auth.sign_in_device.record",
  });

  await auditLog("auth.oidc.login", {
    userId: user.id,
    ipAddress: ip,
    details: secondFactorDetail(secondFactor),
  });
}
