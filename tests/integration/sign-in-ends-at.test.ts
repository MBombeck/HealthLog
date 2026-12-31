/**
 * `sessionEndsAt`: every answer that hands an app a refresh token says when
 * that sign-in ends for good, and a renewal never moves it.
 *
 * Real routes against a real database, one per way an app gets a pair: the
 * password, a passkey, the second factor, the single sign-on and web handoffs,
 * a password change and the renewal itself, a renewal whose answer was lost
 * included.
 */
import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as OTPAuth from "otpauth";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("next/headers", async () => {
  const { cookieJar, headerJar } = await import("./mock-next-headers");
  return {
    headers: vi.fn(async () => ({
      get: (name: string) => headerJar.get(name.toLowerCase()) ?? null,
    })),
    cookies: vi.fn(async () => ({
      get: (name: string) => {
        const value = cookieJar.get(name);
        return value ? { name, value } : undefined;
      },
      set: (name: string, value: string) => {
        cookieJar.set(name, value);
      },
      delete: (name: string) => {
        cookieJar.delete(name);
      },
    })),
  };
});

// The signature check is the one piece a test cannot produce honestly.
vi.mock("@/lib/auth/passkey", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/auth/passkey")>(
      "@/lib/auth/passkey",
    );
  return { ...actual, verifyAuthentication: vi.fn() };
});

const { hashToken } = await import("@/lib/auth/hmac");
const { hashPassword } = await import("@/lib/auth/password");
const { mintNativeHandoff } = await import("@/lib/auth/oidc-native-handoff");

const DAY_MS = 24 * 60 * 60 * 1000;
const PHRASE = ["fixture", "phrase", "long", "enough", "42"].join("-");
const NEXT_PHRASE = ["another", "fixture", "phrase", "43"].join("-");
const NATIVE = {
  "user-agent": "HealthLog-iOS/1.8 CFNetwork",
  "x-client-type": "native",
  "x-device-id": "device-1",
  "x-forwarded-for": "203.0.113.7",
};

interface Pair {
  token: string;
  refreshToken: string;
  refreshTokenExpiresAt: string;
  sessionEndsAt?: string;
}

async function post(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Record<string, unknown>> {
  const all = { ...NATIVE, ...headers };
  headerJar.clear();
  for (const [k, v] of Object.entries(all)) headerJar.set(k, v);
  const { POST } = (await import(`@/app${path}/route`)) as {
    POST: (request: NextRequest) => Promise<Response>;
  };
  const response = await POST(
    new NextRequest(`http://localhost:3000${path}`, {
      method: "POST",
      headers: { ...all, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { data: Record<string, unknown> }).data;
}

/** The end the answer must name: 180 days from the stored sign-in. */
async function expectEnd(data: unknown): Promise<Pair> {
  const pair = data as Pair;
  const row = await getPrismaClient().refreshToken.findUniqueOrThrow({
    where: { tokenHash: hashToken(pair.refreshToken) },
  });
  expect(pair.sessionEndsAt).toBe(
    new Date(row.familyStartedAt.getTime() + 180 * DAY_MS).toISOString(),
  );
  return pair;
}

async function seedUser(extra: Record<string, unknown> = {}) {
  return getPrismaClient().user.create({
    data: {
      username: "ends-at",
      email: "ends-at@example.test",
      timezone: "UTC",
      passwordHash: await hashPassword(PHRASE),
      onboardingCompletedAt: new Date(),
      ...extra,
    },
  });
}

const signIn = async () =>
  expectEnd(
    await post("/api/auth/login", { email: "ends-at", password: PHRASE }),
  );

const refresh = async (pair: Pair) =>
  (await post("/api/auth/refresh", {
    refreshToken: pair.refreshToken,
  })) as unknown as Pair;

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
});

describe("sessionEndsAt on a sign-in", () => {
  it("with a password", async () => {
    await seedUser();
    await signIn();
  });

  it("with a passkey", async () => {
    const user = await seedUser();
    const { verifyAuthentication } = await import("@/lib/auth/passkey");
    vi.mocked(verifyAuthentication).mockResolvedValue({
      verification: { verified: true },
      passkey: { userId: user.id },
    } as never);
    await expectEnd(
      await post("/api/auth/passkey/login-verify", {
        challengeId: "challenge-1",
        credential: { id: "credential-1" },
      }),
    );
  });

  it("with a second factor", async () => {
    const { encrypt } = await import("@/lib/crypto");
    const { generateTotpSecret } = await import("@/lib/auth/mfa/totp");
    const { createMfaChallenge } = await import("@/lib/auth/mfa/challenge");
    const factor = generateTotpSecret();
    const user = await seedUser({
      totpSecretEncrypted: encrypt(factor),
      totpConfirmedAt: new Date(),
    });
    const { ticket } = await createMfaChallenge(user.id, "login");
    await expectEnd(
      await post("/api/auth/mfa/verify", {
        mfaTicket: ticket,
        method: "totp",
        code: new OTPAuth.TOTP({
          secret: OTPAuth.Secret.fromBase32(factor),
        }).generate(),
      }),
    );
  });

  it.each([
    ["oidc", "/api/auth/oidc/native/token"],
    ["web_login", "/api/auth/native/token"],
  ] as const)("through the %s handoff", async (flow, path) => {
    const user = await seedUser();
    const codeVerifier = "v".repeat(64);
    const { code } = await mintNativeHandoff({
      userId: user.id,
      flow,
      appCodeChallenge: createHash("sha256")
        .update(codeVerifier)
        .digest("base64url"),
    });
    await expectEnd(await post(path, { code, codeVerifier }));
  });

  it("anew with a password change, which starts a new sign-in", async () => {
    await seedUser();
    const pair = await signIn();
    await expectEnd(
      await post(
        "/api/auth/password",
        {
          currentPassword: PHRASE,
          newPassword: NEXT_PHRASE,
          confirmPassword: NEXT_PHRASE,
        },
        { authorization: `Bearer ${pair.token}` },
      ),
    );
  });
});

describe("sessionEndsAt across renewals", () => {
  /** A sign-in 100 days old, so a sign-in dated anew would show. */
  async function agedSignIn() {
    await seedUser();
    const pair = await signIn();
    const familyStartedAt = new Date(Date.now() - 100 * DAY_MS);
    await getPrismaClient().refreshToken.update({
      where: { tokenHash: hashToken(pair.refreshToken) },
      data: { familyStartedAt },
    });
    return {
      pair,
      end: new Date(familyStartedAt.getTime() + 180 * DAY_MS).toISOString(),
    };
  }

  it("stays the same while the refresh token's own expiry moves", async () => {
    const { pair, end } = await agedSignIn();
    const second = await refresh(pair);
    const third = await refresh(second);
    expect([second.sessionEndsAt, third.sessionEndsAt]).toEqual([end, end]);
    expect(third.refreshTokenExpiresAt < end).toBe(true);
  });

  it("stays the same when a renewal's answer was lost and the token is sent again", async () => {
    const { pair, end } = await agedSignIn();
    await refresh(pair);
    // Nobody received that answer: the app sends what it still holds, twice.
    const again = await refresh(pair);
    const repeated = await refresh(pair);
    expect(repeated.refreshToken).toBe(again.refreshToken);
    expect([again.sessionEndsAt, repeated.sessionEndsAt]).toEqual([end, end]);
    expect((await refresh(repeated)).sessionEndsAt).toBe(end);
  });
});
