import { describe, it, expect, vi, beforeEach } from "vitest";

// Single-use claiming is covered against Postgres in
// tests/integration/oauth-callback-single-use.test.ts; here every callback
// is the first and only one.
vi.mock("@/lib/oauth/callback-claim", () => ({
  settleOAuthCallback: (_p: string, _s: string, run: () => Promise<unknown>) =>
    run(),
  consumeLedgerState: async (
    _p: string,
    _s: string,
    consume: (tx: unknown) => Promise<unknown>,
  ) => consume((await import("@/lib/db")).prisma),
  duplicateOAuthCallback: async () => null,
}));

vi.mock("@/lib/integrations/oauth-kit/connect-target", () => ({
  verifyCallbackActor: async (record: string, session: string) =>
    session === record
      ? { ok: true, guardianUserId: null }
      : { ok: false, reason: "cross_user" },
}));

vi.mock("@/lib/integrations/oauth-kit/account-link", () => ({
  ALREADY_LINKED_REASON: "already_linked",
  accountLinkedElsewhere: vi.fn(async () => false),
}));

vi.mock("@/lib/api-handler", () => ({
  apiHandler: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
  AUTH_ERROR_CODES: { missing: "missing" },
  HttpError: class extends Error {},
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    googleHealthOAuthState: { delete: vi.fn() },
    googleHealthConnection: { upsert: vi.fn() },
  },
}));

vi.mock("@/lib/auth/session", () => ({
  getSession: vi.fn(async () => ({ user: { id: "u1" } })),
}));

vi.mock("@/lib/logging/context", () => ({
  annotate: vi.fn(),
  getEvent: () => ({
    setError: vi.fn(),
    addWarning: vi.fn(),
    addExternalCall: vi.fn(),
  }),
}));

vi.mock("@/lib/auth/audit", () => ({ auditLog: vi.fn() }));
vi.mock("@/lib/crypto", () => ({ encrypt: (s: string) => `enc:${s}` }));
vi.mock("@/lib/integrations/status", () => ({ markReconnected: vi.fn() }));
vi.mock("@/lib/jobs/boss-ready", () => ({ enqueueWhenBossReady: vi.fn() }));
vi.mock("@/lib/google-health/credentials", () => ({
  getUserGoogleHealthCredentials: vi.fn(async () => ({
    clientId: "c",
    clientSecret: "s",
  })),
}));

const { exchangeMock, fetchMock } = vi.hoisted(() => ({
  exchangeMock: vi.fn(),
  fetchMock: vi.fn(),
}));
vi.mock("@/lib/google-health/oauth", () => ({
  googleHealthOAuth: { exchange: exchangeMock },
  getGoogleHealthScopeString: () => "scope",
}));
// The profile read runs for real against this fetch, so the test covers the
// mapping from Google's body to the redirect reason, not a mocked error.
vi.mock("@/lib/safe-fetch", () => ({ safeFetch: fetchMock }));

import { GET } from "../route";
import { prisma } from "@/lib/db";
import { GOOGLE_HEALTH_OAUTH_STATE_COOKIE } from "@/lib/google-health/oauth-state";
import type { NextRequest } from "next/server";

process.env.NEXT_PUBLIC_APP_URL = "https://app.example";

const stateDelete = prisma.googleHealthOAuthState.delete as ReturnType<
  typeof vi.fn
>;
const upsert = prisma.googleHealthConnection.upsert as ReturnType<typeof vi.fn>;

const NOT_LINKED_BODY = {
  error: {
    code: 400,
    message: "The account is not linked to Google Health.",
    status: "FAILED_PRECONDITION",
    details: [
      {
        "@type": "type.googleapis.com/google.rpc.ErrorInfo",
        reason: "ACCOUNT_NOT_LINKED",
        domain: "health.googleapis.com",
      },
    ],
  },
};

function makeReq(): NextRequest {
  return {
    url: "https://app.example/api/google-health/callback?code=auth-code&state=S",
    cookies: {
      get: (name: string) =>
        name === GOOGLE_HEALTH_OAUTH_STATE_COOKIE ? { value: "S" } : undefined,
    },
  } as unknown as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  stateDelete.mockResolvedValue({
    userId: "u1",
    expiresAt: new Date(Date.now() + 60_000),
    codeVerifier: "verifier",
  });
  exchangeMock.mockResolvedValue({
    access_token: "at",
    refresh_token: "rt",
    expires_in: 3600,
  });
  upsert.mockResolvedValue({});
});

describe("GET /api/google-health/callback", () => {
  it("names an account without a Google Health profile and stores nothing", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(NOT_LINKED_BODY), { status: 400 }),
    );
    const res = await GET(makeReq());
    const location = res.headers.get("location") ?? "";
    expect(location).toContain("googleHealth=error");
    expect(location).toContain("reason=account_not_linked");
    expect(upsert).not.toHaveBeenCalled();
  });

  it("keeps the generic token reason for any other profile refusal", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { code: 400, status: "INVALID_ARGUMENT", message: "bad" },
        }),
        { status: 400 },
      ),
    );
    const res = await GET(makeReq());
    expect(res.headers.get("location")).toContain("reason=token");
    expect(upsert).not.toHaveBeenCalled();
  });

  it("connects an account whose profile reads", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ name: "users/g-1/profile" }), {
        status: 200,
      }),
    );
    const res = await GET(makeReq());
    expect(res.headers.get("location")).toContain("googleHealth=connected");
    expect(upsert.mock.calls[0]![0].create.googleUserId).toBe("g-1");
  });
});
