/**
 * #2066 — the account's choice for its own second factor at single sign-on,
 * end to end against real Postgres and a mock identity provider (the harness
 * of `managed-profile-handover-stepup-sso.test.ts`).
 *
 *   - the question is asked only after an SSO sign-in confirmed with the own
 *     factor, never after a recovery code, exactly once;
 *   - with `PROVIDER` stored, an SSO sign-in skips the factor and is audited
 *     as such, while step-up and a password sign-in still demand it;
 *   - an MFA policy covering the account overrides the choice and blocks it;
 *   - the choice needs a fresh factor on a cookie session (no Bearer, no SSO
 *     alone), writes its audit row, and goes with the last factor.
 */
import { createServer, type Server } from "node:http";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";

import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import * as OTPAuth from "otpauth";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";
import { _resetOidcCacheForTests } from "@/lib/auth/oidc";

process.env.API_TOKEN_HMAC_KEY ??=
  "test-hmac-key-sso-second-factor-choice-32-bytes-minimum-1";

vi.mock("@/lib/notifications/dispatch-localised", () => ({
  dispatchLocalisedNotification: vi.fn(async () => {}),
}));

const APP = "http://localhost:3000";
const CLIENT_ID = "healthlog-test";
const CLIENT_SECRET = "client-secret-for-the-mock-idp";

// ── The mock identity provider ──────────────────────────────────────────────

interface Grant {
  sub: string;
  email: string;
  nonce: string;
  codeChallenge: string;
}

let idp: Server;
let ISSUER = "";
let privateKey: CryptoKey;
let publicJwk: Record<string, unknown>;
const grants = new Map<string, Grant>();

function s256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

beforeAll(async () => {
  const pair = await generateKeyPair("ES256");
  privateKey = pair.privateKey;
  publicJwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "ES256" };

  idp = createServer(async (req, res) => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const path = new URL(req.url ?? "/", ISSUER).pathname;
    if (path === "/.well-known/openid-configuration") {
      return json(200, {
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
      });
    }
    if (path === "/jwks") return json(200, { keys: [publicJwk] });
    if (path === "/token" && req.method === "POST") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const form = new URLSearchParams(raw);
      const grant = grants.get(form.get("code") ?? "");
      if (
        !grant ||
        form.get("client_id") !== CLIENT_ID ||
        form.get("client_secret") !== CLIENT_SECRET ||
        s256(form.get("code_verifier") ?? "") !== grant.codeChallenge
      ) {
        return json(400, { error: "invalid_grant" });
      }
      grants.delete(form.get("code") ?? "");
      const idToken = await new SignJWT({
        nonce: grant.nonce,
        email: grant.email,
        email_verified: true,
      })
        .setProtectedHeader({ alg: "ES256", kid: "k1" })
        .setIssuer(ISSUER)
        .setAudience(CLIENT_ID)
        .setSubject(grant.sub)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);
      return json(200, { id_token: idToken, token_type: "Bearer" });
    }
    json(404, { error: "not_found" });
  });
  await new Promise<void>((resolve) => idp.listen(0, "127.0.0.1", resolve));
  ISSUER = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => idp.close(() => resolve()));
});

// ── Signing in through the provider ─────────────────────────────────────────

type NextResponseLike = Response & {
  cookies?: { get(name: string): { value: string } | undefined };
};

function setCookie(response: Response, name: string): string | undefined {
  return (response as NextResponseLike).cookies?.get(name)?.value || undefined;
}

let sequence = 0;

/**
 * The browser's trip: the login route, the provider, the callback. Returns the
 * callback's answer; the session (when one is minted) lands in the cookie jar.
 */
async function signInThroughProvider(
  identity: {
    sub: string;
    email: string;
  },
  native = false,
): Promise<Response> {
  const { GET: login } = await import("@/app/api/auth/oidc/login/route");
  // The app's own PKCE challenge, as the iPhone app sends it.
  const appChallenge = s256("native-app-verifier-0123456789abcdefghijklmnop");
  const started = await login(
    new NextRequest(
      native
        ? `${APP}/api/auth/oidc/login?client=native&code_challenge=${appChallenge}`
        : `${APP}/api/auth/oidc/login`,
    ),
  );
  const location = new URL(started.headers.get("location") ?? "");
  expect(location.origin + location.pathname).toBe(`${ISSUER}/authorize`);
  const stateCookie = setCookie(started, "oidc_auth_state");
  expect(stateCookie).toBeDefined();

  const code = `code-${sequence++}`;
  grants.set(code, {
    ...identity,
    nonce: location.searchParams.get("nonce") ?? "",
    codeChallenge: location.searchParams.get("code_challenge") ?? "",
  });
  const state = location.searchParams.get("state") ?? "";

  const { GET: callback } = await import("@/app/api/auth/oidc/callback/route");
  return callback(
    new NextRequest(
      `${APP}/api/auth/oidc/callback?code=${code}&state=${encodeURIComponent(state)}`,
      { headers: { cookie: `oidc_auth_state=${stateCookie}` } },
    ),
  );
}

function post(path: string, body?: unknown): NextRequest {
  return new NextRequest(`${APP}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
}

type RouteFn = (request: NextRequest) => Promise<Response>;

async function mfaVerify(mfaTicket: string, code: string) {
  const { POST } = await import("@/app/api/auth/mfa/verify/route");
  return (POST as unknown as RouteFn)(
    post("/api/auth/mfa/verify", { mfaTicket, method: "totp", code }),
  );
}

function codeFor(secret: string): string {
  return new OTPAuth.TOTP({
    issuer: "HealthLog",
    label: "HealthLog",
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secret),
  }).generate({ timestamp: Date.now() });
}

function put(path: string, body: unknown): NextRequest {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  const auth = headerJar.get("authorization");
  if (auth) headers.authorization = auth;
  return new NextRequest(`${APP}${path}`, {
    method: "PUT",
    headers,
    body: JSON.stringify(body),
  });
}

async function choose(choice: "APP" | "PROVIDER", source = "sign_in") {
  const { PUT } = await import("@/app/api/auth/me/sso-second-factor/route");
  return (PUT as unknown as RouteFn)(
    put("/api/auth/me/sso-second-factor", { choice, source }),
  );
}

async function passwordLogin(email: string, password: string) {
  const { POST } = await import("@/app/api/auth/login/route");
  return (POST as unknown as RouteFn)(
    post("/api/auth/login", { email, password }),
  );
}

async function handover(profileId: string) {
  const { POST } =
    await import("@/app/api/managed-profiles/[id]/handover/route");
  const { handoverCreateBody } =
    await import("@/lib/queries/use-managed-profiles");
  return POST(
    post(
      `/api/managed-profiles/${profileId}/handover`,
      handoverCreateBody({ profileId, expiresInDays: 7, proposals: [] }),
    ),
    { params: Promise.resolve({ id: profileId }) },
  );
}

async function errorCode(res: Response): Promise<string | undefined> {
  return ((await res.json()) as { meta?: { errorCode?: string } }).meta
    ?.errorCode;
}

// A throwaway sign-in phrase for the password-path case, built at run time.
const PHRASE = ["plain", "test", "phrase", "for", "sso"].join("-");

/** An account bound to the provider, with an authenticator app and a password. */
async function ssoAccountWithTotp(extra: Record<string, unknown> = {}) {
  const prisma = getPrismaClient();
  const suffix = sequence++;
  const { generateTotpSecret } = await import("@/lib/auth/mfa/totp");
  const { encrypt } = await import("@/lib/crypto");
  const { hashPassword } = await import("@/lib/auth/password");
  const secret = generateTotpSecret();
  const user = await prisma.user.create({
    data: {
      username: `sso-${suffix}`,
      email: `sso-${suffix}@example.test`,
      passwordHash: await hashPassword(PHRASE),
      oidcIssuer: ISSUER,
      oidcSub: `subject-${suffix}`,
      onboardingCompletedAt: new Date(),
      totpSecretEncrypted: encrypt(secret),
      totpConfirmedAt: new Date(),
      totpLastStep: null,
      ...extra,
    },
  });
  return {
    user,
    secret,
    identity: { sub: user.oidcSub!, email: user.email! },
  };
}

/** The ticket the callback parked for the login page, or undefined. */
function handoffTicket(cb: Response): string | undefined {
  const raw = setCookie(cb, "oidc_mfa_handoff");
  if (!raw) return undefined;
  return (JSON.parse(decodeURIComponent(raw)) as { ticket: string }).ticket;
}

/** SSO sign-in plus the own factor; answers the verify response's meta. */
async function ssoWithFactor(
  identity: { sub: string; email: string },
  secret: string,
) {
  cookieJar.clear();
  const cb = await signInThroughProvider(identity);
  const ticket = handoffTicket(cb);
  expect(ticket).toBeDefined();
  const verified = await mfaVerify(ticket!, codeFor(secret));
  expect(verified.status).toBe(200);
  return (await verified.json()) as { meta?: { ssoFactorChoice?: boolean } };
}

async function auditDetails(userId: string, action: string) {
  const rows = await getPrismaClient().auditLog.findMany({
    where: { userId, action },
    select: { details: true },
  });
  return rows.map(
    (r) => JSON.parse(String(r.details ?? "{}")) as Record<string, unknown>,
  );
}

// ── Lifecycle ───────────────────────────────────────────────────────────────

const MINUTE = 60 * 1000;
let clock = 0;

/** Move the wall clock the app reads; past 30 s so a TOTP code is new. */
function advance(ms: number) {
  clock += ms;
  vi.setSystemTime(clock);
}

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
  grants.clear();
  _resetOidcCacheForTests();
  const { forgetMfaPolicy } = await import("@/lib/auth/mfa-enrollment");
  forgetMfaPolicy();
  process.env.APP_URL = APP;
  process.env.NEXT_PUBLIC_APP_URL = APP;
  process.env.OIDC_ISSUER_URL = ISSUER;
  process.env.OIDC_CLIENT_ID = CLIENT_ID;
  process.env.OIDC_CLIENT_SECRET = CLIENT_SECRET;
  process.env.OIDC_BUTTON_LABEL = "Example ID";
  vi.useFakeTimers({ toFake: ["Date"] });
  clock = Date.now();
  vi.setSystemTime(clock);
});

afterEach(() => {
  vi.useRealTimers();
  for (const key of [
    "OIDC_ISSUER_URL",
    "OIDC_CLIENT_ID",
    "OIDC_CLIENT_SECRET",
    "OIDC_BUTTON_LABEL",
  ]) {
    delete process.env[key];
  }
});

// ── The tests ───────────────────────────────────────────────────────────────

describe("the SSO second-factor choice", () => {
  it("asks after SSO with the factor, stores PROVIDER with an audit row, then skips only the SSO challenge", async () => {
    const { user, secret, identity } = await ssoAccountWithTotp();
    const prisma = getPrismaClient();

    const first = await ssoWithFactor(identity, secret);
    expect(first.meta?.ssoFactorChoice).toBe(true);
    const asked = await prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { ssoSecondFactor: true },
    });
    expect(asked.ssoSecondFactor).toBe("APP");

    // "Yes, ask only there", seconds after the factor.
    const chosen = await choose("PROVIDER");
    expect(chosen.status).toBe(200);
    expect(await auditDetails(user.id, "auth.mfa.sso_choice.provider")).toEqual(
      [{ choice: "provider", source: "sign_in" }],
    );

    // The next SSO sign-in opens a session without the challenge, and the
    // session carries no factor stamp.
    advance(1000);
    cookieJar.clear();
    const cb = await signInThroughProvider(identity);
    expect(handoffTicket(cb)).toBeUndefined();
    expect(cookieJar.get("healthlog_session")).toBeDefined();
    const latest = await prisma.session.findFirstOrThrow({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      select: { mfaVerifiedAt: true },
    });
    expect(latest.mfaVerifiedAt).toBeNull();
    expect(await auditDetails(user.id, "auth.oidc.login")).toContainEqual({
      second_factor: "provider",
    });

    // Step-up still demands the own factor.
    const { createManagedProfile } =
      await import("@/lib/managed-profiles/create");
    const { profile } = await createManagedProfile({
      creatorId: user.id,
      displayName: "Robin",
      dateOfBirth: null,
      locale: "en",
      timezone: "UTC",
    });
    const refused = await handover(profile.id);
    expect(refused.status).toBe(401);
    expect(await errorCode(refused)).toBe("auth.stepup.required");

    // And a password sign-in still asks for it.
    cookieJar.clear();
    const pw = await passwordLogin(user.email!, PHRASE);
    expect(pw.status).toBe(200);
    const pwBody = (await pw.json()) as { meta?: { mfaRequired?: boolean } };
    expect(pwBody.meta?.mfaRequired).toBe(true);
    expect(cookieJar.get("healthlog_session")).toBeUndefined();
  });

  it("skips the factor only on the web: a native SSO sign-in still asks for it", async () => {
    const { user, identity } = await ssoAccountWithTotp({
      ssoSecondFactor: "PROVIDER",
    });

    const cb = await signInThroughProvider(identity, true);
    expect([302, 303, 307]).toContain(cb.status);
    const back = new URL(cb.headers.get("location") ?? "");
    // The app gets the factor ticket, never a handoff code.
    expect(back.searchParams.get("mfa_ticket")).toBeTruthy();
    expect(back.searchParams.get("code")).toBeNull();
    expect(
      await getPrismaClient().oidcNativeHandoff.count({
        where: { userId: user.id },
      }),
    ).toBe(0);
  });

  it("is overridden and blocked by an MFA policy covering the account", async () => {
    const { user, secret, identity } = await ssoAccountWithTotp({
      ssoSecondFactor: "PROVIDER",
      mfaEnforced: true,
    });

    // The stored choice is set aside: SSO asks for the factor again, and the
    // question is not asked.
    expect(
      (await ssoWithFactor(identity, secret)).meta?.ssoFactorChoice,
    ).toBeUndefined();

    // The choice is not open, even with a fresh factor.
    const refused = await choose("PROVIDER", "settings");
    expect(refused.status).toBe(409);
    expect(await errorCode(refused)).toBe("auth.sso_factor.unavailable");

    const { GET } = await import("@/app/api/auth/me/mfa/route");
    const status = await (GET as unknown as RouteFn)(
      new NextRequest(`${APP}/api/auth/me/mfa`),
    );
    expect(
      ((await status.json()) as { data: { ssoSecondFactor: unknown } }).data
        .ssoSecondFactor,
    ).toEqual({ choosable: false, askAtSsoSignIn: true });
    expect(await auditDetails(user.id, "auth.mfa.sso_choice.provider")).toEqual(
      [],
    );
  });

  it("needs a fresh factor on a cookie session, never a Bearer token", async () => {
    const { user, secret, identity } = await ssoAccountWithTotp();
    await ssoWithFactor(identity, secret);

    // Ten minutes on, the factor is stale.
    advance(10 * MINUTE);
    const stale = await choose("PROVIDER", "settings");
    expect(stale.status).toBe(401);
    expect(await errorCode(stale)).toBe("auth.stepup.required");

    // A Bearer token, even a wildcard one, never reaches it.
    cookieJar.clear();
    const { hashToken } = await import("@/lib/auth/hmac");
    const raw = `hlk_${"0123456789abcdef".repeat(3)}`;
    await getPrismaClient().apiToken.create({
      data: {
        userId: user.id,
        name: "bearer",
        tokenHash: hashToken(raw),
        permissions: ["*"],
        expiresAt: new Date("2099-01-01T00:00:00Z"),
      },
    });
    headerJar.set("authorization", `Bearer ${raw}`);
    const bearer = await choose("PROVIDER", "settings");
    expect(bearer.status).toBe(401);

    const row = await getPrismaClient().user.findUniqueOrThrow({
      where: { id: user.id },
      select: { ssoSecondFactor: true },
    });
    // Still what the question stored: neither refusal moved it.
    expect(row.ssoSecondFactor).toBe("APP");
  });

  it("asks exactly once, and not after a recovery code", async () => {
    const { user, secret, identity } = await ssoAccountWithTotp();

    // A recovery-code sign-in does not ask.
    const { regenerateRecoveryCodes } =
      await import("@/lib/auth/mfa/recovery-codes");
    const [code] = await regenerateRecoveryCodes(user.id, 1);
    cookieJar.clear();
    const cb = await signInThroughProvider(identity);
    const { POST } = await import("@/app/api/auth/mfa/verify/route");
    const viaRecovery = await (POST as unknown as RouteFn)(
      post("/api/auth/mfa/verify", {
        mfaTicket: handoffTicket(cb),
        method: "recovery",
        code,
      }),
    );
    expect(viaRecovery.status).toBe(200);
    expect(((await viaRecovery.json()) as { meta?: unknown }).meta).toBe(
      undefined,
    );

    // Shown once, left unanswered: it stores APP and never comes back.
    expect((await ssoWithFactor(identity, secret)).meta?.ssoFactorChoice).toBe(
      true,
    );
    const after = await getPrismaClient().user.findUniqueOrThrow({
      where: { id: user.id },
      select: { ssoSecondFactor: true },
    });
    expect(after.ssoSecondFactor).toBe("APP");
    advance(MINUTE);
    expect(
      (await ssoWithFactor(identity, secret)).meta?.ssoFactorChoice,
    ).toBeUndefined();
    // Nothing changed, so nothing is audited.
    expect(await auditDetails(user.id, "auth.mfa.sso_choice.app")).toEqual([]);
  });

  it("goes with the last factor", async () => {
    const { user, secret, identity } = await ssoAccountWithTotp({
      ssoSecondFactor: "APP",
    });
    await ssoWithFactor(identity, secret);
    expect((await choose("PROVIDER", "settings")).status).toBe(200);

    advance(MINUTE);
    const { POST } = await import("@/app/api/auth/me/mfa/disable/route");
    const disabled = await (POST as unknown as RouteFn)(
      post("/api/auth/me/mfa/disable", {
        method: "totp",
        code: codeFor(secret),
      }),
    );
    expect(disabled.status).toBe(200);
    const row = await getPrismaClient().user.findUniqueOrThrow({
      where: { id: user.id },
      select: { ssoSecondFactor: true },
    });
    expect(row.ssoSecondFactor).toBeNull();
    // The end of the skip is audited like any change back to asking.
    expect(await auditDetails(user.id, "auth.mfa.sso_choice.app")).toEqual([
      { choice: "app", source: "factor_removed" },
    ]);
  });

  it("never leaves a skip behind without a factor, and a first factor starts over", async () => {
    const { user } = await ssoAccountWithTotp({ totpConfirmedAt: null });
    const { recordSsoFactorChoice, resetSsoFactorChoice } =
      await import("@/lib/auth/sso-second-factor");
    const prisma = getPrismaClient();
    const choiceOf = async () =>
      (
        await prisma.user.findUniqueOrThrow({
          where: { id: user.id },
          select: { ssoSecondFactor: true },
        })
      ).ssoSecondFactor;

    // A factor removed between the route's check and the write: the write
    // itself refuses, so no skip waits for a factor enrolled later.
    expect(
      await recordSsoFactorChoice(user.id, "PROVIDER", "settings", null),
    ).toBe(false);
    expect(await choiceOf()).toBeNull();
    expect(await auditDetails(user.id, "auth.mfa.sso_choice.provider")).toEqual(
      [],
    );

    // A skip that is there anyway (written before this rule) is cleared, and
    // audited, when the first factor is enrolled again.
    await prisma.user.update({
      where: { id: user.id },
      data: { ssoSecondFactor: "PROVIDER", totpConfirmedAt: new Date() },
    });
    await resetSsoFactorChoice(user.id, "factor_added", null);
    expect(await choiceOf()).toBeNull();
    expect(await auditDetails(user.id, "auth.mfa.sso_choice.app")).toEqual([
      { choice: "app", source: "factor_added" },
    ]);
  });
});
