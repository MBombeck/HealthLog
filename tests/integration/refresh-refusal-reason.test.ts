/**
 * Why a refresh was refused, asked of the route against a real database.
 *
 * `meta.reason` is what an app says to the person and what it does with
 * entries not sent yet, so each value is pinned to the stored row that earns
 * it: `expired` only for a token that ran out untouched, `ended` for a revoked
 * or exchanged one whatever its age, `unknown` for everything that must not
 * tell a caller whether an account exists. The codes are the ones shipped
 * apps already read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { withoutRequestId } from "@/__tests__/helpers/error-envelope";

import { getPrismaClient, truncateAllTables } from "./setup";

const { issueAccessAndRefresh, revokeRefreshToken, rotateRefreshToken } =
  await import("@/lib/auth/refresh-token");
const { hashToken } = await import("@/lib/auth/hmac");
const { lockAccountForDeletion } =
  await import("@/lib/account-deletion/lifecycle");
const { cleanupAuthLedgers } = await import("@/lib/jobs/auth-ledger-cleanup");
const { POST } = await import("@/app/api/auth/refresh/route");

const DAY_MS = 86_400_000;
const DEVICE = "reason-device";
const POLICY = {
  policy: "native" as const,
  accessTokenDays: 1,
  refreshTokenDays: 60,
  tokenLabel: "native",
};

async function signIn(username: string) {
  const user = await getPrismaClient().user.create({
    data: { username, email: `${username}@example.test` },
  });
  const pair = await issueAccessAndRefresh({
    userId: user.id,
    policy: POLICY,
    deviceId: DEVICE,
    source: "test",
  });
  return { user, token: pair.refreshToken };
}

function change(token: string, data: Record<string, unknown>) {
  return getPrismaClient().refreshToken.update({
    where: { tokenHash: hashToken(token) },
    data,
  });
}

const ranOut = (daysAgo = 1) => ({
  expiresAt: new Date(Date.now() - daysAgo * DAY_MS),
});

async function refresh(token: string, deviceId: string | null = DEVICE) {
  const response = await POST(
    new Request("https://health.example/api/auth/refresh", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "HealthLog-iOS/1.0",
        "x-forwarded-for": "203.0.113.7",
        ...(deviceId === null ? {} : { "x-device-id": deviceId }),
      },
      body: JSON.stringify({ refreshToken: token }),
    }) as never,
  );
  const text = withoutRequestId(await response.text());
  const body = JSON.parse(text) as {
    data: unknown;
    error: unknown;
    meta?: { errorCode?: string; reason?: string };
  };
  return { status: response.status, text, body };
}

async function expectRefusal(
  answer: Awaited<ReturnType<typeof refresh>>,
  errorCode: string,
  reason: string,
) {
  expect(answer.status).toBe(401);
  expect(answer.body).toEqual({
    data: null,
    error: expect.any(String),
    meta: { errorCode, reason },
  });
}

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/auth/refresh: meta.reason", () => {
  it("expired: ran out, never exchanged, never revoked", async () => {
    const { token } = await signIn("ran-out");
    await change(token, ranOut());
    await expectRefusal(
      await refresh(token),
      "auth.refresh.invalid",
      "expired",
    );
  });

  it("expired: the family reached its absolute end", async () => {
    const { token } = await signIn("family-end");
    await change(token, {
      familyStartedAt: new Date(Date.now() - 181 * DAY_MS),
    });
    await expectRefusal(
      await refresh(token),
      "auth.refresh.invalid",
      "expired",
    );
  });

  it("ended: revoked, also when it has run out since", async () => {
    const { token } = await signIn("revoked");
    await revokeRefreshToken(token);
    await expectRefusal(await refresh(token), "auth.refresh.revoked", "ended");
    await change(token, ranOut());
    await expectRefusal(await refresh(token), "auth.refresh.revoked", "ended");
  });

  it("ended: exchanged and run out since is never expired", async () => {
    const { token } = await signIn("used-ran-out");
    const next = await rotateRefreshToken({
      refreshToken: token,
      policy: POLICY,
      deviceId: DEVICE,
    });
    expect(next.ok).toBe(true);
    await change(token, ranOut());
    await expectRefusal(await refresh(token), "auth.refresh.invalid", "ended");
    // From another device too: `ended` comes first.
    await expectRefusal(
      await refresh(token, "another-device"),
      "auth.refresh.invalid",
      "ended",
    );
  });

  it("ended: a replay, and the family it takes down with it", async () => {
    const { token } = await signIn("replayed");
    const next = await rotateRefreshToken({
      refreshToken: token,
      policy: POLICY,
      deviceId: DEVICE,
    });
    if (!next.ok) throw new Error(next.reason);
    // The new pair was used, so the old token is not a lost answer.
    await getPrismaClient().apiToken.update({
      where: { tokenHash: hashToken(next.bundle.accessToken) },
      data: { lastUsedAt: new Date() },
    });
    await expectRefusal(await refresh(token), "auth.refresh.reuse", "ended");
    await expectRefusal(
      await refresh(next.bundle.refreshToken),
      "auth.refresh.revoked",
      "ended",
    );
  });

  it("unknown: no such token, another device and an erased account answer byte for byte the same", async () => {
    const missing = await refresh(`hlr_${"0".repeat(64)}`);
    await expectRefusal(missing, "auth.refresh.invalid", "unknown");

    const { token } = await signIn("other-device");
    const other = await refresh(token, "another-device");
    const unnamed = await refresh(token, null);
    await change(token, ranOut());
    const otherRanOut = await refresh(token, "another-device");

    const erased = await signIn("erased");
    await getPrismaClient().user.delete({ where: { id: erased.user.id } });
    const gone = await refresh(erased.token);

    for (const answer of [other, unnamed, otherRanOut, gone]) {
      expect(answer.status).toBe(missing.status);
      expect(answer.text).toBe(missing.text);
    }
  });

  it("an account waiting for its deletion answers like any sign-out", async () => {
    const signedOut = await signIn("signed-out");
    await revokeRefreshToken(signedOut.token);
    const pending = await signIn("pending");
    await getPrismaClient().$transaction((tx) =>
      lockAccountForDeletion(tx, {
        userId: pending.user.id,
        requestedById: pending.user.id,
        requestedAt: new Date(),
        purgeAt: new Date(Date.now() + 7 * DAY_MS),
      }),
    );
    expect((await refresh(pending.token)).text).toBe(
      (await refresh(signedOut.token)).text,
    );
  });

  it("says expired for 30 days, then the row is gone and the answer is unknown", async () => {
    const kept = await signIn("kept");
    await change(kept.token, ranOut(29));
    const purged = await signIn("purged");
    await change(purged.token, ranOut(31));
    await cleanupAuthLedgers(getPrismaClient());
    await expectRefusal(
      await refresh(kept.token),
      "auth.refresh.invalid",
      "expired",
    );
    await expectRefusal(
      await refresh(purged.token),
      "auth.refresh.invalid",
      "unknown",
    );
  });

  it("writes neither the token nor its hash nor the device to the audit row or the log", async () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      });
    }
    const write = process.stdout.write.bind(process.stdout);
    vi.spyOn(process.stdout, "write").mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      lines.push(String(chunk));
      return true;
    }) as typeof write);

    const { user, token } = await signIn("quiet");
    await change(token, ranOut());
    await refresh(token);
    await refresh(token, "another-device");
    vi.restoreAllMocks();

    const rows = await getPrismaClient().auditLog.findMany({
      where: { action: "auth.token.refresh.failed" },
    });
    expect(rows.map((r) => r.details).join(" ")).toContain("device_mismatch");
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.userId === null)).toBe(true);

    const log = lines.join("\n");
    expect(log).toContain("auth.token.refresh.failed");
    for (const secret of [
      token,
      hashToken(token),
      DEVICE,
      "another-device",
      user.id,
    ]) {
      expect(JSON.stringify(rows)).not.toContain(secret);
      expect(log).not.toContain(secret);
    }
  });
});
