import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import {
  consumeInviteToken,
  recordInviteConsumer,
} from "@/lib/auth/invite-token";
import { normaliseAccountEmail, registerSchema } from "@/lib/validations/auth";
import { accountNameTaken } from "@/lib/auth/account-name-taken";
import { hashPassword, checkPasswordStrength } from "@/lib/auth/password";
import { createSession, getSession } from "@/lib/auth/session";
import { recordSignInDevice } from "@/lib/auth/login-alert";
import { auditLog } from "@/lib/auth/audit";
import { apiSuccess, apiError } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { checkAuthSurfaceRateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { NextRequest, NextResponse } from "next/server";
import { apiHandler } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import { resolveServerLocale } from "@/lib/i18n/server-locale";
import { checkPasswordBreachIfEnabled } from "@/lib/password-breach-check";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import {
  isValidTimezone,
  resolveServerDefaultTimezone,
} from "@/lib/tz/resolver";
import { isOidcOnly } from "@/lib/auth/oidc";
import * as firstAccount from "@/lib/auth/setup-token";
import { usesTokenTransport } from "@/lib/auth/token-transport";
import { refuseWhenCookieCannotStick } from "@/lib/auth/transport-refusal";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

// One code for a taken username and a taken address, like the one message.
const TAKEN = { errorCode: "auth.register.taken" };
const INVITE_INVALID = { errorCode: "auth.register.invite_invalid" };

export const POST = apiHandler(async (request: NextRequest) => {
  // OIDC_ONLY must block self-registration too — otherwise anyone can
  // self-provision a fresh password account and bypass the operator's
  // SSO-only policy outright, invite token or not.
  if (isOidcOnly()) {
    return apiError("Registration is disabled. Sign in with SSO.", 403, {
      errorCode: "oidc_only",
    });
  }

  // v1.38.19 — an invitation creates a NEW account, so it can never be
  // accepted from inside a live session.
  //
  // The route used to read no session at all: a request carrying a valid
  // `healthlog_session` was handled exactly like an anonymous one, and the
  // unconditional `createSession` at the end overwrote the caller's cookie
  // with the fresh account's. An admin opening his own invite link to check it
  // was signed out of his admin account and into a stranger's onboarding, his
  // previous session row still valid server-side and no longer reachable.
  //
  // Refused BEFORE the rate limit on purpose: this is a state, not an attempt,
  // and spending the 5-per-15-minutes bucket on it would lock the door for the
  // person the invitation is actually for, who may well share the IP.
  // `getSession` is the optional resolver — it answers `null` for an anonymous
  // caller instead of throwing, which `requireAuth` would.
  const existingSession = await getSession();
  if (existingSession) {
    annotate({ action: { name: "auth.register.refused_authenticated" } });
    return apiError(
      "Already signed in. Sign out first to use an invitation",
      409,
      { errorCode: "auth.already_authenticated" },
    );
  }

  // v1.4.43 — tighten to a global bucket when the trust chain
  // is misconfigured; otherwise byte-equivalent per-IP semantics.
  const rl = await checkAuthSurfaceRateLimit(
    request,
    "auth:register",
    5,
    15 * 60 * 1000,
  );
  const ip = rl.ip ?? "unknown";
  if (!rl.allowed) {
    return NextResponse.json(
      {
        data: null,
        error: "Too many registration attempts. Please try again later.",
      },
      { status: 429, headers: rateLimitHeaders(rl) },
    );
  }

  const userCount = await prisma.user.count();

  // Check if registration is enabled.
  // Safety valve: when there are zero users, always allow bootstrap registration.
  let registrationEnabled = true;
  try {
    const settings = await prisma.appSettings.findUnique({
      where: { id: "singleton" },
    });
    if (settings && !settings.registrationEnabled && userCount > 0) {
      registrationEnabled = false;
    }
  } catch {
    // Table may not exist yet; allow registration
  }
  const parsed = await parseJsonBody(request, registerSchema, {
    maxBytes: 64 * 1024,
  });
  if (!parsed.ok) return parsed.error;
  // Before the account is created and an invitation is used up.
  const transportRefusal = refuseWhenCookieCannotStick(parsed.data);
  if (transportRefusal) return transportRefusal;

  const {
    username,
    password,
    timezone: timezoneInput,
    inviteToken,
  } = parsed.data;
  const email = normaliseAccountEmail(parsed.data.email);

  // v1.15.20 — closed registration still admits a valid invite. The
  // token itself is 32 random bytes behind a keyed hash and the surface
  // is rate-limited (5 / 15 min / IP), so a distinct "invalid invite"
  // message is a UX win, not an oracle.
  if (!registrationEnabled && !inviteToken) {
    return apiError("Registration is disabled", 403);
  }
  const setupProven = await firstAccount.isProven(parsed.data.setupToken);
  if (userCount === 0 && !setupProven) return firstAccount.setupRefusal();

  // v1.4.25 — accept a browser-detected timezone from the
  // registration form. Validate against the runtime IANA list; on
  // any invalid value (or absence), fall back to the admin-
  // configured server default. The `User.timezone` column has a
  // hard-coded "Europe/Berlin" default at the schema layer, so the
  // worst-case chain still produces a usable string.
  let timezone: string;
  const trimmedTimezone = timezoneInput?.trim() ?? "";
  if (trimmedTimezone && isValidTimezone(trimmedTimezone)) {
    timezone = trimmedTimezone;
  } else {
    timezone = await resolveServerDefaultTimezone();
  }

  // Check if email or username already taken (unified message to prevent enumeration)
  //
  // The ordering is deliberate and load-bearing. This runs BEFORE the password
  // strength check, the breach lookup and the Argon2id hash below, so a taken
  // address answers after one indexed SELECT and a free one answers after
  // zxcvbn plus an outbound round-trip plus tens of milliseconds of hashing.
  // The status code already gives the answer away, so today the gap tells a
  // caller nothing extra. It would be the whole answer the moment somebody
  // unified the 409 into the success shape to close the oracle: the clock
  // would then say what the status code no longer does. Anyone doing that has
  // to move this block after the hash in the same change.
  if (await accountNameTaken(email, username)) {
    return apiError("Username or email already taken", 409, TAKEN);
  }

  // Validate password strength (locale-aware feedback)
  const locale = await resolveServerLocale({ request });
  const strength = checkPasswordStrength(password, [username, email], locale);
  if (!strength.isAcceptable) {
    return apiError(
      strength.feedback[0] || "Password too weak (score < 3)",
      422,
    );
  }

  // v1.23 — reject a registration password found in a known breach corpus
  // (HIBP k-anonymity). Fail-open on an unreachable HIBP.
  const breach = await checkPasswordBreachIfEnabled(password);
  if (breach?.breached) {
    return apiError(
      getServerTranslator(locale).t("auth.passwordBreached"),
      422,
    );
  }

  const passwordHash = await hashPassword(password);

  // v1.15.20 — consume the invite LAST, after every other validation,
  // so a taken username or weak password can never burn one of the
  // invite's uses. The guarded increment inside `consumeInviteToken`
  // makes the last-use race safe under concurrent signups.
  //
  // v1.16.1 — consume whenever a token was sent, not only when the
  // invite is the admission requirement. A signup through an invite
  // link while registration happens to be open used to leave the
  // invite untouched, so the issuer's ledger (uses, consumers) was
  // silently incomplete. The consume stays a hard 403 only when
  // registration is closed (the invite is the door key); under open
  // registration a stale or exhausted token is annotated and the
  // signup proceeds uninvited.
  let inviteId: string | null = null;
  if (inviteToken) {
    const consumed = await consumeInviteToken(inviteToken);
    if (consumed.ok) {
      inviteId = consumed.inviteId;
    } else {
      annotate({
        action: { name: "auth.register.invite_rejected" },
        meta: {
          reason: consumed.reason,
          registration_open: registrationEnabled,
        },
      });
      if (!registrationEnabled) {
        return apiError("Invalid or expired invite", 403, INVITE_INVALID);
      }
    }
  }

  // v1.28.42 — the first registered user becomes ADMIN (and needs the setup
  // token, `claimIfFirst`). Deriving that from the early `userCount` would be
  // a check-then-act race: two signups in the empty-DB window would both be
  // minted ADMIN. The count+insert is serialised behind a transaction-scoped
  // advisory lock and re-counted inside it, so the second one is minted USER;
  // no hashing or HIBP work runs under the lock. A concurrent same-name
  // signup surfaces the unique index as `P2002`, mapped to the unified 409.
  const user = await prisma
    .$transaction(async (tx) => {
      // `pg_advisory_xact_lock` returns void, which the client cannot
      // deserialize as a column — selecting FROM it yields a plain int row.
      await tx.$queryRaw`
        SELECT 1 AS locked
        FROM pg_advisory_xact_lock(hashtextextended('register:first-admin', 0))
      `;
      const priorUsers = await tx.user.count();
      firstAccount.claimIfFirst(priorUsers, setupProven);
      const role = priorUsers === 0 ? "ADMIN" : "USER";
      // 1.50 — the owner's own account closes open sign-up in the same
      // transaction: until the setup's sign-up step (or Admin › General)
      // opens it, only invited people can register, so nobody slips in
      // between the claim and that question. A server claimed through single
      // sign-on keeps its setting; there the identity provider decides who
      // may sign in.
      if (role === "ADMIN") {
        await tx.appSettings.upsert({
          where: { id: "singleton" },
          create: { id: "singleton", registrationEnabled: false },
          update: { registrationEnabled: false },
        });
      }
      return tx.user.create({
        data: {
          email,
          username,
          passwordHash,
          role,
          timezone,
        },
      });
    })
    .catch((err: unknown) => {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        return null;
      }
      if (err instanceof firstAccount.SetupRequired) return err;
      throw err;
    });

  if (user === null) {
    return apiError("Username or email already taken", 409, TAKEN);
  }
  if (user instanceof Error) return firstAccount.setupRefusal();
  if (user.role === "ADMIN") await firstAccount.afterClaim(user.id, ip);

  // A browser gets its session now (`createSession` anchors `hl_onboarding`;
  // a fresh user is always pending). The native app signs in afterwards.
  const ua = request.headers.get("user-agent");
  if (!usesTokenTransport(request.headers)) {
    await createSession(user.id, true, ip, ua);
  }

  // Record the registering device silently, so the first login from it does
  // not fire a "new device" alert; a genuinely new device still alerts.
  const device = { userId: user.id, ip, userAgent: ua, alertOnNew: false };
  fireAndForget(() => recordSignInDevice(device), {
    action: "auth.sign_in_device.record",
  });

  // Stamp the consumer onto the invite (informational, best-effort —
  // the use itself was already counted atomically above).
  if (inviteId) {
    await recordInviteConsumer(inviteId, user.id);
  }

  await auditLog("auth.register", {
    userId: user.id,
    ipAddress: ip,
    details: { method: "password", timezone, invited: inviteId !== null },
  });

  annotate({ action: { name: "auth.register" } });

  return apiSuccess(
    {
      user: { id: user.id, username: user.username, email: user.email },
    },
    201,
  );
});
