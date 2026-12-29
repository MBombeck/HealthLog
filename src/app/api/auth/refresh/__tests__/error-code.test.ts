/**
 * v1.7.0 — stable machine `errorCode` on POST /api/auth/refresh.
 *
 * Native clients string-adjacent-detected refresh failure before this
 * change. A stable `errorCode` lets iOS branch terminal re-auth
 * (`auth.refresh.reuse` / `auth.refresh.revoked`) from a transient blip
 * without parsing the human-prose `error`. This pins the mapping from
 * `RotationFailureReason` to the wire `errorCode`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/rate-limit", () => ({
  checkAuthSurfaceRateLimit: vi.fn().mockResolvedValue({
    allowed: true,
    remaining: 60,
    resetAt: 0,
    ip: "203.0.113.7",
  }),
}));

vi.mock("@/lib/auth/audit", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/auth/native-client", () => ({
  resolveTokenPolicy: vi.fn(() => ({
    policy: "native",
    accessTokenDays: 1,
    refreshTokenDays: 60,
    tokenLabel: "native",
  })),
}));

vi.mock("@/lib/auth/refresh-token", () => ({
  rotateRefreshToken: vi.fn(),
  revokeRefreshToken: vi.fn(),
}));

vi.mock("@/lib/logging/transports", () => ({ emitIfSampled: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => ({ get: () => null })),
  cookies: vi.fn(async () => ({
    get: () => undefined,
    set: () => {},
    delete: () => {},
  })),
}));

import { POST } from "../route";
import { rotateRefreshToken } from "@/lib/auth/refresh-token";

function makeRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/auth/refresh", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

type Envelope = {
  data: null;
  error: string;
  meta?: { errorCode?: string; reason?: string };
};

beforeEach(() => {
  vi.mocked(rotateRefreshToken).mockReset();
});

describe("POST /api/auth/refresh — stable errorCode (v1.7.0)", () => {
  it("returns auth.refresh.reuse on a consumed-token replay", async () => {
    vi.mocked(rotateRefreshToken).mockResolvedValue({
      ok: false,
      reason: "already_used",
    });
    const res = await POST(makeRequest({ refreshToken: "hlr_replayed" }));
    expect(res.status).toBe(401);
    const json = (await res.json()) as Envelope;
    expect(json.meta?.errorCode).toBe("auth.refresh.reuse");
  });

  it("returns a non-terminal 409 auth.refresh.superseded to a concurrent-rotation loser", async () => {
    vi.mocked(rotateRefreshToken).mockResolvedValue({
      ok: false,
      reason: "superseded",
    });
    const res = await POST(makeRequest({ refreshToken: "hlr_raced" }));
    expect(res.status).toBe(409);
    const json = (await res.json()) as Envelope;
    expect(json.meta?.errorCode).toBe("auth.refresh.superseded");
  });

  it("returns auth.refresh.revoked when the family was revoked out-of-band", async () => {
    vi.mocked(rotateRefreshToken).mockResolvedValue({
      ok: false,
      reason: "revoked",
    });
    const res = await POST(makeRequest({ refreshToken: "hlr_revoked" }));
    expect(res.status).toBe(401);
    const json = (await res.json()) as Envelope;
    expect(json.meta?.errorCode).toBe("auth.refresh.revoked");
  });

  it("returns auth.refresh.invalid for a not-found token", async () => {
    vi.mocked(rotateRefreshToken).mockResolvedValue({
      ok: false,
      reason: "not_found",
    });
    const res = await POST(makeRequest({ refreshToken: "hlr_unknown" }));
    expect(res.status).toBe(401);
    const json = (await res.json()) as Envelope;
    expect(json.meta?.errorCode).toBe("auth.refresh.invalid");
  });

  it("returns auth.refresh.invalid for an expired token", async () => {
    vi.mocked(rotateRefreshToken).mockResolvedValue({
      ok: false,
      reason: "expired",
    });
    const res = await POST(makeRequest({ refreshToken: "hlr_expired" }));
    expect(res.status).toBe(401);
    const json = (await res.json()) as Envelope;
    expect(json.meta?.errorCode).toBe("auth.refresh.invalid");
  });
});

describe("POST /api/auth/refresh: meta.reason beside the code", () => {
  it.each([
    ["expired", "auth.refresh.invalid", "expired"],
    ["family_ended", "auth.refresh.invalid", "expired"],
    ["consumed_expired", "auth.refresh.invalid", "ended"],
    ["already_used", "auth.refresh.reuse", "ended"],
    ["revoked", "auth.refresh.revoked", "ended"],
    ["not_found", "auth.refresh.invalid", "unknown"],
    ["device_mismatch", "auth.refresh.invalid", "unknown"],
  ] as const)("%s answers %s, %s", async (internal, errorCode, reason) => {
    vi.mocked(rotateRefreshToken).mockResolvedValue({
      ok: false,
      reason: internal,
    });
    const res = await POST(makeRequest({ refreshToken: "presented" }));
    expect(res.status).toBe(401);
    const json = (await res.json()) as Envelope;
    expect(json.data).toBeNull();
    expect(json.meta).toMatchObject({ errorCode, reason });
  });

  it("names no reason on the 409: that sign-in is not over", async () => {
    vi.mocked(rotateRefreshToken).mockResolvedValue({
      ok: false,
      reason: "superseded",
    });
    const res = await POST(makeRequest({ refreshToken: "presented" }));
    const json = (await res.json()) as Envelope;
    expect(json.meta).not.toHaveProperty("reason");
  });
});
