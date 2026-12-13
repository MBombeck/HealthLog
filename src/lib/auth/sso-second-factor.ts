/**
 * The account's choice for its own second factor at single sign-on (#2066).
 *
 * An account with an authenticator app or a security key is asked for it
 * after every SSO sign-in, because HealthLog cannot see what the identity
 * provider checked. The account may say, once and with a fresh proof of that
 * factor, that its provider already asks for a second step
 * (`User.ssoSecondFactor = PROVIDER`). From then on an SSO sign-in skips the
 * own factor. Nothing else moves:
 *
 *   - the factor stays enrolled, so `requireFreshMfa` and every conditional
 *     step-up still demand it (an SSO session never stamps `mfaVerifiedAt`);
 *   - a password sign-in still asks for it;
 *   - an admin policy (`mfaRequired`, `mfaRequiredForAdmins`, `mfaEnforced`)
 *     overrides the choice: while one covers the account, SSO asks again and
 *     the choice is not offered. The stored value is kept for when it lifts.
 *
 * The identity provider's `amr` / `acr` claims are never read: the account
 * says it itself, with proof.
 */
import { prisma } from "@/lib/db";
import type { SsoSecondFactor } from "@/generated/prisma/client";
import { auditLog } from "@/lib/auth/audit";
import { isOidcConfigured } from "@/lib/auth/oidc";
import { mfaPolicyCoversAccount } from "@/lib/auth/mfa-enrollment";
import { isNativeClientRequest } from "@/lib/auth/issue-token";
import { shouldIssueBearerToken } from "@/lib/auth/native-client";
import type { MfaChallengeKind } from "@/lib/auth/mfa/challenge";

export type { SsoSecondFactor };

/** The audit action for a change of the choice, by the stored value. */
export const SSO_CHOICE_AUDIT_ACTIONS = {
  APP: "auth.mfa.sso_choice.app",
  PROVIDER: "auth.mfa.sso_choice.provider",
} as const satisfies Record<SsoSecondFactor, string>;

export type SsoChoiceSource = "sign_in" | "settings";

interface ChoiceUser {
  role: string;
  mfaEnforced: boolean;
  ssoSecondFactor: SsoSecondFactor | null;
}

/**
 * Whether this SSO sign-in skips the account's own factor: only by the
 * account's own choice, and never while a policy covers it.
 */
export async function skipsOwnFactorAtSso(user: ChoiceUser): Promise<boolean> {
  if (user.ssoSecondFactor !== "PROVIDER") return false;
  return !(await mfaPolicyCoversAccount(user));
}

/** The columns `ssoFactorChoiceAvailable` reads. */
export const SSO_CHOICE_USER_SELECT = {
  id: true,
  role: true,
  mfaEnforced: true,
  oidcIssuer: true,
  totpConfirmedAt: true,
  ssoSecondFactor: true,
  ssoSecondFactorAskedAt: true,
} as const;

interface AvailabilityUser extends ChoiceUser {
  id: string;
  oidcIssuer: string | null;
  totpConfirmedAt: Date | null;
}

/**
 * Whether the account may make the choice: SSO is configured on this server,
 * the account has a linked identity and an own factor SSO asks for (an
 * authenticator app or a security key; a passkey alone is never asked for at
 * SSO), and no policy covers it. Never on a public demo.
 */
export async function ssoFactorChoiceAvailable(
  user: AvailabilityUser,
): Promise<boolean> {
  if (process.env.DEMO_MODE === "true") return false;
  if (!isOidcConfigured() || !user.oidcIssuer) return false;
  if (!user.totpConfirmedAt) {
    const keys = await prisma.webauthnMfaCredential.count({
      where: { userId: user.id },
    });
    if (keys === 0) return false;
  }
  return !(await mfaPolicyCoversAccount(user));
}

/**
 * Whether a web sign-in that just confirmed the own factor after SSO asks the
 * question. Asked while the account has never chosen, at most twice: the
 * second showing stores `APP`, so a question left unanswered does not come
 * back. Not after a recovery code, which points at a lost device.
 */
export async function offerSsoFactorChoice(
  userId: string,
  method: "totp" | "recovery" | "webauthn",
  ip: string,
): Promise<boolean> {
  if (method === "recovery") return false;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: SSO_CHOICE_USER_SELECT,
  });
  if (!user || user.ssoSecondFactor !== null) return false;
  if (!(await ssoFactorChoiceAvailable(user))) return false;
  if (user.ssoSecondFactorAskedAt === null) {
    await prisma.user.update({
      where: { id: userId },
      data: { ssoSecondFactorAskedAt: new Date() },
    });
  } else {
    await recordSsoFactorChoice(userId, "APP", "sign_in", ip);
  }
  return true;
}

/**
 * The success `meta` of a second-factor sign-in: `{ ssoFactorChoice: true }`
 * when the browser should ask the question, otherwise nothing. Only for a
 * ticket minted after SSO, and only on the browser transport (the apps do not
 * ask; their sign-in follows the stored choice all the same).
 */
export async function ssoChoiceMeta(
  kind: MfaChallengeKind,
  userId: string,
  method: "totp" | "recovery" | "webauthn",
  ip: string,
  request: Request,
): Promise<Record<string, unknown> | undefined> {
  if (kind !== "login.oidc") return undefined;
  if (
    shouldIssueBearerToken(request.headers) ||
    isNativeClientRequest(request.headers)
  ) {
    return undefined;
  }
  return (await offerSsoFactorChoice(userId, method, ip))
    ? { ssoFactorChoice: true }
    : undefined;
}

/** Store the choice and write its audit row. */
export async function recordSsoFactorChoice(
  userId: string,
  choice: SsoSecondFactor,
  source: SsoChoiceSource,
  ip: string | null,
): Promise<void> {
  await prisma.user.update({
    where: { id: userId },
    data: { ssoSecondFactor: choice },
  });
  await auditLog(SSO_CHOICE_AUDIT_ACTIONS[choice], {
    userId,
    ipAddress: ip,
    details: { choice: choice.toLowerCase(), source },
  });
}

/**
 * Clear the choice when the account's last factor SSO asks for is gone, so a
 * factor enrolled later is asked about once again.
 */
export async function clearSsoFactorChoiceWithoutFactor(
  userId: string,
): Promise<void> {
  const [user, keys] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { totpConfirmedAt: true },
    }),
    prisma.webauthnMfaCredential.count({ where: { userId } }),
  ]);
  if (!user || user.totpConfirmedAt || keys > 0) return;
  await prisma.user.update({
    where: { id: userId },
    data: { ssoSecondFactor: null, ssoSecondFactorAskedAt: null },
  });
}
