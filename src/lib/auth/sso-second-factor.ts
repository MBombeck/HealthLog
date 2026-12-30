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
import { annotate } from "@/lib/logging/context";
import { isOidcConfigured } from "@/lib/auth/oidc";
import { mfaPolicyCoversAccount } from "@/lib/auth/mfa-enrollment";
import { isNativeClientRequest } from "@/lib/auth/issue-token";
import { shouldIssueBearerToken } from "@/lib/auth/native-client";
import type { MfaChallengeKind } from "@/lib/auth/mfa/challenge";
import { isDemoMode } from "@/lib/demo-mode";

export type { SsoSecondFactor };

/** The audit action for a change of the choice, by the stored value. */
export const SSO_CHOICE_AUDIT_ACTIONS = {
  APP: "auth.mfa.sso_choice.app",
  PROVIDER: "auth.mfa.sso_choice.provider",
} as const satisfies Record<SsoSecondFactor, string>;

export type SsoChoiceSource =
  "sign_in" | "settings" | "factor_removed" | "factor_added";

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
  if (isDemoMode()) return false;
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
 * The success `meta` of a second-factor sign-in: `{ ssoFactorChoice: true }`
 * when the browser should ask the question, otherwise nothing. Read only; the
 * route stores the asking with `markSsoFactorChoiceAsked` once the sign-in
 * has succeeded. Only for a ticket minted after SSO, only on the browser
 * transport (a native SSO sign-in always asks for the factor), only while the
 * account has never been asked, and not after a recovery code, which points
 * at a lost device.
 */
export async function ssoChoiceDue(
  kind: MfaChallengeKind,
  userId: string,
  method: "totp" | "recovery" | "webauthn",
  request: Request,
): Promise<Record<string, unknown> | undefined> {
  if (kind !== "login.oidc" || method === "recovery") return undefined;
  if (
    shouldIssueBearerToken(request.headers) ||
    isNativeClientRequest(request.headers)
  ) {
    return undefined;
  }
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: SSO_CHOICE_USER_SELECT,
  });
  if (!user || user.ssoSecondFactor !== null) return undefined;
  return (await ssoFactorChoiceAvailable(user))
    ? { ssoFactorChoice: true }
    : undefined;
}

/**
 * Record that the question was shown: the account stores `APP`, the default
 * it already lives with, so it is asked exactly once and "Keep both" (or a
 * tab closed unanswered) changes nothing. Not audited, since nothing changes.
 * Conditional, so it never overwrites an answer given in another tab.
 * Runs after the sign-in went through, so a failed write never fails it: the
 * question is asked again at the next SSO sign-in.
 */
export async function markSsoFactorChoiceAsked(userId: string): Promise<void> {
  try {
    await prisma.user.updateMany({
      where: { id: userId, ssoSecondFactor: null },
      data: { ssoSecondFactor: "APP" },
    });
  } catch {
    annotate({ meta: { sso_factor_choice_mark_failed: true } });
  }
}

/** An account that still has a factor SSO asks for. */
const HAS_SSO_FACTOR = {
  OR: [
    { totpConfirmedAt: { not: null } },
    { webauthnMfaCredentials: { some: {} } },
  ],
};

/**
 * Store the choice and write its audit row. `PROVIDER` is written only while
 * the account still has a factor, in the same statement, so a factor removed
 * between the availability check and this write cannot leave a skip behind
 * for a factor enrolled later. Answers whether it was stored.
 */
export async function recordSsoFactorChoice(
  userId: string,
  choice: SsoSecondFactor,
  source: SsoChoiceSource,
  ip: string | null,
): Promise<boolean> {
  const { count } = await prisma.user.updateMany({
    where:
      choice === "PROVIDER"
        ? { id: userId, ...HAS_SSO_FACTOR }
        : { id: userId },
    data: { ssoSecondFactor: choice },
  });
  if (count === 0) return false;
  await auditLog(SSO_CHOICE_AUDIT_ACTIONS[choice], {
    userId,
    ipAddress: ip,
    details: { choice: choice.toLowerCase(), source },
  });
  return true;
}

/**
 * Reset the choice when the factor set it was made for is gone or starts
 * over: after the last factor is removed (`factor_removed`), and when a first
 * factor is enrolled again (`factor_added`), so a new factor is asked about
 * once and never skipped unasked. A reset of `PROVIDER` is audited like any
 * other change back to asking.
 */
export async function resetSsoFactorChoice(
  userId: string,
  reason: "factor_removed" | "factor_added",
  ip: string | null,
): Promise<void> {
  const [user, keys] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { totpConfirmedAt: true, ssoSecondFactor: true },
    }),
    prisma.webauthnMfaCredential.count({ where: { userId } }),
  ]);
  if (!user || user.ssoSecondFactor === null) return;
  const factors = (user.totpConfirmedAt ? 1 : 0) + keys;
  if (factors !== (reason === "factor_removed" ? 0 : 1)) return;
  const { count } = await prisma.user.updateMany({
    where: { id: userId, ssoSecondFactor: user.ssoSecondFactor },
    data: { ssoSecondFactor: null },
  });
  if (count === 0 || user.ssoSecondFactor !== "PROVIDER") return;
  await auditLog(SSO_CHOICE_AUDIT_ACTIONS.APP, {
    userId,
    ipAddress: ip,
    details: { choice: "app", source: reason },
  });
}
