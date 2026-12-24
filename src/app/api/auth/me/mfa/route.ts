/**
 * GET /api/auth/me/mfa
 *
 * Second-factor status for the security settings hub: whether TOTP is active,
 * how many recovery codes remain, and the registered WebAuthn security keys.
 * Plain `requireSelfAuth()` — a cookie session or a cookie-equivalent token. This
 * read is NOT elevation-gated, and deliberately so: it returns metadata only
 * (whether TOTP is on, how many recovery codes remain, and each key's name and
 * dates) and no credential material at all — no secret, no code, no public key,
 * no credential id. The web shows the same screen to any authenticated session,
 * and `/api/auth/me` already exposes `totpConfirmedAt` over Bearer, so gating it
 * would only force a factor re-proof to render a screen and buy nothing.
 *
 * Every MUTATION on this surface stays behind `requireMfaManagementAuth`. The
 * argument-less `requireSelfAuth()` keeps the fail-closed scope default, so a
 * narrow-scope token gains no reach here.
 *
 * Returns only metadata: no secret, no recovery-code plaintext, no public key.
 */
import { apiHandler, requireSelfAuth } from "@/lib/api-handler";
import { apiSuccess } from "@/lib/api-response";
import { annotate } from "@/lib/logging/context";
import { prisma } from "@/lib/db";
import { countRemainingRecoveryCodes } from "@/lib/auth/mfa/recovery-codes";
import { recentProofMethods } from "@/lib/auth/second-factor";
import {
  SSO_CHOICE_USER_SELECT,
  ssoFactorChoiceAvailable,
} from "@/lib/auth/sso-second-factor";

export const dynamic = "force-dynamic";

export const GET = apiHandler(async () => {
  const { user, authMethod } = await requireSelfAuth();

  const [recoveryCodesRemaining, webauthn, proofMethods, ssoUser] =
    await Promise.all([
      countRemainingRecoveryCodes(user.id),
      prisma.webauthnMfaCredential.findMany({
        where: { userId: user.id },
        select: { id: true, name: true, createdAt: true, lastUsedAt: true },
        orderBy: { createdAt: "desc" },
      }),
      recentProofMethods(user),
      prisma.user.findUnique({
        where: { id: user.id },
        select: SSO_CHOICE_USER_SELECT,
      }),
    ]);
  const ssoChoosable = ssoUser
    ? await ssoFactorChoiceAvailable(ssoUser)
    : false;

  annotate({ action: { name: "auth.mfa.status" } });

  return apiSuccess({
    totp: { enabled: Boolean(user.totpConfirmedAt) },
    recoveryCodesRemaining,
    webauthn,
    // The security hub also drives the passkey-upgrade nudge from this one
    // status read, so it knows whether the user has already dismissed it.
    passkeyNudgeDismissed: Boolean(user.passkeyUpgradeNudgeDismissed),
    // The ways this account can confirm it is you, the list the recent-proof
    // refusal names. The passkey card offers exactly these before adding one,
    // so an account without a password is not handed a password field. The
    // provider round trip stamps a browser session and nothing else, so a
    // token is never offered it.
    proofMethods:
      authMethod === "cookie"
        ? proofMethods
        : proofMethods.filter((method) => method !== "oidc"),
    // Whether an SSO sign-in still asks for the own factor. `choosable` is
    // false when the choice is not open to the account (no SSO, no linked
    // identity, no factor SSO asks for, an MFA policy); `askAtSsoSignIn` is
    // then what applies, which under a policy is always true.
    ssoSecondFactor: {
      choosable: ssoChoosable,
      askAtSsoSignIn: !ssoChoosable || ssoUser?.ssoSecondFactor !== "PROVIDER",
    },
  });
});
