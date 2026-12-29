import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { createHmac } from "node:crypto";

// --- Module-boundary mocks must come before importing the route. ---

vi.mock("@/lib/api-handler", () => ({
  apiHandler: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
}));

vi.mock("@/lib/db", () => {
  const measurement = {
    updateManyAndReturn: vi.fn(async () => [
      {
        type: "RECOVERY_SCORE",
        measuredAt: new Date("2026-06-01T07:00:00.000Z"),
      },
    ]),
    // What an earlier sync stored of the deleted record.
    findMany: vi.fn(async () => [
      {
        id: "m1",
        type: "RECOVERY_SCORE",
        measuredAt: new Date("2026-06-01T07:00:00.000Z"),
      },
    ]),
  };
  return {
    prisma: {
      whoopConnection: { findUnique: vi.fn() },
      measurement,
      workout: { deleteMany: vi.fn() },
      // The soft-delete runs under the account's measurement lock.
      $transaction: (run: (tx: unknown) => unknown) =>
        run({ measurement, $queryRaw: async () => [] }),
    },
  };
});

vi.mock("@/lib/whoop/credentials", () => ({
  getUserWhoopCredentials: vi.fn(),
}));

vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(),
  rateLimitHeaders: vi.fn(() => ({})),
}));

vi.mock("@/lib/api-response", () => ({
  getClientIp: vi.fn(() => "203.0.113.7"),
}));

vi.mock("@/lib/logging/context", () => ({
  annotate: vi.fn(),
  getEvent: vi.fn(() => ({
    setAuth: vi.fn(),
    addWarning: vi.fn(),
  })),
}));

import { POST } from "../route";
import { prisma } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { getGlobalBoss } from "@/lib/jobs/boss-instance";
import { getUserWhoopCredentials } from "@/lib/whoop/credentials";
import type { WhoopConnection } from "@/generated/prisma/client";

/** The local connection of WHOOP user 42. */
const CONNECTION: WhoopConnection = {
  id: "conn-1",
  userId: "user-1",
  whoopUserId: "42",
  accessToken: "sealed-access",
  refreshToken: "sealed-refresh",
  tokenExpiresAt: new Date("2027-01-01T00:00:00.000Z"),
  scope: null,
  lastSyncedAt: null,
  resourceCursors: null,
  backfillCompletedAt: null,
  sleepTimelineBackfillAt: null,
  maxHeartRate: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

/**
 * The client secret of the user's WHOOP app. WHOOP signs every delivery with
 * it; the path secret above is a different value and never signs anything.
 */
const CLIENT_SECRET = "whoop-app-client-secret-for-tests";

const SECRET = "test-whoop-webhook-secret";
const ORIGINAL_SECRET = process.env.WHOOP_WEBHOOK_SECRET;
const NOW = 1_700_000_000_000;

function signedRequest(
  body: object,
  opts: {
    signatureValid?: boolean;
    timestamp?: number;
    signingSecret?: string;
  } = {},
): NextRequest {
  const rawBody = JSON.stringify(body);
  const timestamp = String(opts.timestamp ?? NOW);
  const signingSecret =
    opts.signingSecret ??
    (opts.signatureValid === false ? "wrong" : CLIENT_SECRET);
  const signature = createHmac("sha256", signingSecret)
    .update(timestamp + rawBody, "utf8")
    .digest("base64");
  return new NextRequest(
    "https://app.example.com/api/whoop/webhook/" + SECRET,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-WHOOP-Signature": signature,
        "X-WHOOP-Signature-Timestamp": timestamp,
      },
      body: rawBody,
    },
  );
}

const ctx = (token: string) => ({ params: Promise.resolve({ token }) });

beforeEach(() => {
  vi.resetAllMocks();
  process.env.WHOOP_WEBHOOK_SECRET = SECRET;
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.mocked(checkRateLimit).mockResolvedValue({
    allowed: true,
    count: 1,
    limit: 60,
    remaining: 59,
    reset: NOW + 60_000,
  } as never);
  vi.mocked(getUserWhoopCredentials).mockResolvedValue({
    clientId: "client-id",
    clientSecret: CLIENT_SECRET,
  });
});

afterEach(() => {
  vi.useRealTimers();
  process.env.WHOOP_WEBHOOK_SECRET = ORIGINAL_SECRET;
});

describe("POST /api/whoop/webhook/[token]", () => {
  it("rate-limits BEFORE any secret/signature work", async () => {
    vi.mocked(checkRateLimit).mockResolvedValueOnce({
      allowed: false,
      count: 61,
      limit: 60,
      remaining: 0,
      reset: NOW + 60_000,
    } as never);

    const req = signedRequest({
      user_id: 42,
      id: "abc",
      type: "recovery.updated",
    });
    const res = await POST(req, ctx(SECRET));

    expect(res.status).toBe(429);
    // No connection lookup happened — the rate limit short-circuited.
    expect(prisma.whoopConnection.findUnique).not.toHaveBeenCalled();
    expect(getGlobalBoss).not.toHaveBeenCalled();
  });

  it("rejects a bad path-segment secret with 401, no work done", async () => {
    const req = signedRequest({
      user_id: 42,
      id: "abc",
      type: "recovery.updated",
    });
    const res = await POST(req, ctx("wrong-token"));

    expect(res.status).toBe(401);
    expect(prisma.whoopConnection.findUnique).not.toHaveBeenCalled();
  });

  it("rejects a forged HMAC signature with 401, no work done", async () => {
    vi.mocked(prisma.whoopConnection.findUnique).mockResolvedValue(CONNECTION);
    const req = signedRequest(
      { user_id: 42, id: "abc", type: "recovery.updated" },
      { signatureValid: false },
    );
    const res = await POST(req, ctx(SECRET));

    expect(res.status).toBe(401);
    expect(getGlobalBoss).not.toHaveBeenCalled();
    expect(prisma.measurement.updateManyAndReturn).not.toHaveBeenCalled();
  });

  it("accepts a delivery signed the WHOOP way, with the app's client secret", async () => {
    const send = vi.fn().mockResolvedValue("job-id");
    vi.mocked(getGlobalBoss).mockReturnValue({ send } as never);
    vi.mocked(prisma.whoopConnection.findUnique).mockResolvedValue(CONNECTION);

    // base64(HMAC-SHA256(timestamp + raw body, client_secret)), byte for
    // byte as WHOOP documents it.
    const rawBody =
      '{"user_id":42,"id":"abc","type":"sleep.updated","trace_id":"t-1"}';
    const timestamp = String(NOW);
    const signature = createHmac("sha256", CLIENT_SECRET)
      .update(timestamp + rawBody)
      .digest("base64");
    const req = new NextRequest(
      "https://app.example.com/api/whoop/webhook/" + SECRET,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-WHOOP-Signature": signature,
          "X-WHOOP-Signature-Timestamp": timestamp,
        },
        body: rawBody,
      },
    );
    const res = await POST(req, ctx(SECRET));

    expect(res.status).toBe(200);
    expect(getUserWhoopCredentials).toHaveBeenCalledWith("user-1");
    expect(send).toHaveBeenCalledWith("whoop-sleep-sync", {
      userId: "user-1",
      resourceId: "abc",
    });
  });

  it("refuses a body signed with the path secret instead of the client secret", async () => {
    vi.mocked(prisma.whoopConnection.findUnique).mockResolvedValue(CONNECTION);
    const req = signedRequest(
      { user_id: 42, id: "abc", type: "recovery.updated" },
      { signingSecret: SECRET },
    );
    const res = await POST(req, ctx(SECRET));

    expect(res.status).toBe(401);
    expect(getGlobalBoss).not.toHaveBeenCalled();
  });

  it("does nothing for a user whose app credentials are gone", async () => {
    vi.mocked(prisma.whoopConnection.findUnique).mockResolvedValue(CONNECTION);
    vi.mocked(getUserWhoopCredentials).mockResolvedValue(null);
    const req = signedRequest({
      user_id: 42,
      id: "abc",
      type: "recovery.deleted",
    });
    const res = await POST(req, ctx(SECRET));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "unknown_user" });
    expect(prisma.measurement.updateManyAndReturn).not.toHaveBeenCalled();
  });

  it("rejects a stale timestamp with 401", async () => {
    vi.mocked(prisma.whoopConnection.findUnique).mockResolvedValue(CONNECTION);
    const req = signedRequest(
      { user_id: 42, id: "abc", type: "recovery.updated" },
      { timestamp: NOW - 10 * 60 * 1000 },
    );
    const res = await POST(req, ctx(SECRET));
    expect(res.status).toBe(401);
  });

  it("enqueues the matching per-resource sync on a valid `*.updated`", async () => {
    const send = vi.fn().mockResolvedValue("job-id");
    vi.mocked(getGlobalBoss).mockReturnValue({ send } as never);
    vi.mocked(prisma.whoopConnection.findUnique).mockResolvedValue(CONNECTION);

    const req = signedRequest({
      user_id: 42,
      id: "abc",
      type: "recovery.updated",
    });
    const res = await POST(req, ctx(SECRET));

    expect(res.status).toBe(200);
    expect(prisma.whoopConnection.findUnique).toHaveBeenCalledWith({
      where: { whoopUserId: "42" },
      select: { userId: true, user: { select: { deletionRequestedAt: true } } },
    });
    // v1.16.16 (iOS #17) — the resource id rides through so the worker can do
    // a targeted fetch-by-id refresh instead of re-walking the collection.
    expect(send).toHaveBeenCalledWith("whoop-recovery-sync", {
      userId: "user-1",
      resourceId: "abc",
    });
  });

  it("returns 200 unknown_user for an unrecognised WHOOP user (no retry storm)", async () => {
    vi.mocked(prisma.whoopConnection.findUnique).mockResolvedValue(null);

    const req = signedRequest({
      user_id: 99,
      id: "abc",
      type: "sleep.updated",
    });
    const res = await POST(req, ctx(SECRET));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "unknown_user" });
    expect(getGlobalBoss).not.toHaveBeenCalled();
  });

  it("soft-deletes the recovery's own rows on a `recovery.deleted` event", async () => {
    vi.mocked(prisma.whoopConnection.findUnique).mockResolvedValue(CONNECTION);

    // The v2 recovery webhook id is the associated sleep's UUID, which also
    // prefixes the night's sleep rows — the match names the recovery's ids.
    const req = signedRequest({
      user_id: 42,
      id: "sleep-uuid",
      type: "recovery.deleted",
    });
    const res = await POST(req, ctx(SECRET));

    expect(res.status).toBe(200);
    expect(prisma.measurement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: "user-1",
          source: "WHOOP",
          externalId: {
            in: [
              "sleep-uuid:recovery",
              "sleep-uuid:hrv_rmssd",
              "sleep-uuid:rhr",
              "sleep-uuid:spo2",
              "sleep-uuid:skin_temp",
            ],
          },
          deletedAt: null,
        },
      }),
    );
    expect(prisma.measurement.updateManyAndReturn).toHaveBeenCalledWith({
      where: { userId: "user-1", id: { in: ["m1"] }, deletedAt: null },
      data: { deletedAt: expect.any(Date), syncVersion: { increment: 1 } },
      select: { type: true, measuredAt: true },
    });
  });
});
