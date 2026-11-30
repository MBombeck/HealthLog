/**
 * Refresh rotation whose answer never reached the device.
 *
 * The server commits a rotation before its answer leaves. A client timeout, a
 * dropped connection or an app suspended mid-request loses that answer, and
 * the device presents the consumed token again on its next refresh. Reuse
 * detection used to read that as a stolen token and revoke the device's
 * family: the phone was signed out for a slow server or a flaky network.
 *
 * The consumed token is now exchanged again when the pair it was rotated into
 * is untouched, and reuse detection still fires the moment that pair has been
 * used. Real Postgres: the conditional updates are the thing under test.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";

const { issueAccessAndRefresh, rotateRefreshToken, LOST_ROTATION_WINDOW_MS } =
  await import("@/lib/auth/refresh-token");
const { resolveBearerToken, BearerAuthError } =
  await import("@/lib/auth/bearer");
const { hashToken } = await import("@/lib/auth/hmac");
const { prisma } = await import("@/lib/db");

const NATIVE_POLICY = {
  policy: "native" as const,
  accessTokenDays: 1,
  refreshTokenDays: 60,
  tokenLabel: "native",
};
const DEVICE_ID = "lost-answer-device-1";

async function seedUser(username: string) {
  return getPrismaClient().user.create({
    data: { username, email: `${username}@example.test` },
  });
}

async function bearerVerdict(rawToken: string): Promise<string> {
  try {
    await resolveBearerToken(rawToken, { kind: "wildcard-only" });
  } catch (error) {
    if (error instanceof BearerAuthError) return error.reason;
    throw error;
  }
  return "accepted";
}

function rotate(refreshToken: string, deviceId: string | null = DEVICE_ID) {
  return rotateRefreshToken({
    refreshToken,
    policy: NATIVE_POLICY,
    deviceId,
  });
}

/** The phone received the rotated pair and sent a request with it. */
async function markUsed(accessToken: string) {
  await getPrismaClient().apiToken.update({
    where: { tokenHash: hashToken(accessToken) },
    data: { lastUsedAt: new Date() },
  });
}

async function liveFamily(userId: string) {
  return getPrismaClient().refreshToken.findMany({
    where: { userId, revokedAt: null, usedAt: null },
  });
}

async function signIn(username: string) {
  const user = await seedUser(username);
  const pair = await issueAccessAndRefresh({
    userId: user.id,
    policy: NATIVE_POLICY,
    deviceId: DEVICE_ID,
    source: "test",
  });
  return { user, pair };
}

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("refresh rotation — an answer lost on its way to the device", () => {
  it("exchanges the consumed token again and retires the pair nobody received", async () => {
    const { user, pair } = await signIn("lost-once");
    const lost = await rotate(pair.refreshToken);
    if (!lost.ok) throw new Error(`rotation failed: ${lost.reason}`);

    // The device never saw `lost`; it presents what it still holds.
    const retry = await rotate(pair.refreshToken);
    if (!retry.ok) throw new Error(`retry refused: ${retry.reason}`);
    expect(retry.recovered).toBe(true);

    expect(await bearerVerdict(retry.bundle.accessToken)).toBe("accepted");
    expect(await bearerVerdict(lost.bundle.accessToken)).toBe("revoked");
    expect(await rotate(lost.bundle.refreshToken)).toEqual({
      ok: false,
      reason: "revoked",
    });

    const live = await liveFamily(user.id);
    expect(live.map((r) => r.tokenHash)).toEqual([
      hashToken(retry.bundle.refreshToken),
    ]);

    // The recovered pair rotates like any other.
    const next = await rotate(retry.bundle.refreshToken);
    expect(next.ok).toBe(true);
  });

  it("recovers a second lost answer the same way", async () => {
    const { user, pair } = await signIn("lost-twice");
    const lostOne = await rotate(pair.refreshToken);
    const lostTwo = await rotate(pair.refreshToken);
    expect(lostOne.ok && lostTwo.ok).toBe(true);

    const third = await rotate(pair.refreshToken);
    if (!third.ok) throw new Error(`third refused: ${third.reason}`);
    expect(third.recovered).toBe(true);
    expect(await liveFamily(user.id)).toHaveLength(1);
  });

  it("still revokes the family once the rotated pair has been used", async () => {
    const { user, pair } = await signIn("used-successor");
    const rotated = await rotate(pair.refreshToken);
    if (!rotated.ok) throw new Error(`rotation failed: ${rotated.reason}`);
    await markUsed(rotated.bundle.accessToken);

    expect(await rotate(pair.refreshToken)).toEqual({
      ok: false,
      reason: "already_used",
    });
    expect(await bearerVerdict(rotated.bundle.accessToken)).toBe("revoked");
    expect(await liveFamily(user.id)).toHaveLength(0);
  });

  it("still revokes the family once the rotated refresh token has rotated on", async () => {
    const { user, pair } = await signIn("rotated-successor");
    const rotated = await rotate(pair.refreshToken);
    if (!rotated.ok) throw new Error(`rotation failed: ${rotated.reason}`);
    const onward = await rotate(rotated.bundle.refreshToken);
    expect(onward.ok).toBe(true);

    expect(await rotate(pair.refreshToken)).toEqual({
      ok: false,
      reason: "already_used",
    });
    expect(await liveFamily(user.id)).toHaveLength(0);
  });

  it("does not recover a replay under another device id or none", async () => {
    for (const deviceId of ["someone-else", null]) {
      await truncateAllTables(getPrismaClient());
      const { user, pair } = await signIn(`other-device-${deviceId ?? "none"}`);
      const rotated = await rotate(pair.refreshToken);
      expect(rotated.ok).toBe(true);
      const replay = await rotate(pair.refreshToken, deviceId);
      expect(replay).toEqual({ ok: false, reason: "already_used" });
      expect(await liveFamily(user.id)).toHaveLength(0);
    }
  });

  it("does not recover a replay past the window", async () => {
    const { user, pair } = await signIn("past-window");
    const rotated = await rotate(pair.refreshToken);
    expect(rotated.ok).toBe(true);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.now() + LOST_ROTATION_WINDOW_MS + 60_000));
    try {
      expect(await rotate(pair.refreshToken)).toEqual({
        ok: false,
        reason: "already_used",
      });
    } finally {
      vi.useRealTimers();
    }
    expect(await liveFamily(user.id)).toHaveLength(0);
  });

  it("RACE: the rotated pair used while the replay is judged revokes the family", async () => {
    const { user, pair } = await signIn("race-use");
    const rotated = await rotate(pair.refreshToken);
    if (!rotated.ok) throw new Error(`rotation failed: ${rotated.reason}`);

    // The holder of the rotated pair sends a request between the replay's
    // look at that pair (the second refresh-token lookup of the call) and its
    // retirement of it.
    const original = prisma.refreshToken.findUnique.bind(prisma.refreshToken);
    let lookups = 0;
    let usedInsideTheWindow = false;
    const spy = vi
      .spyOn(prisma.refreshToken, "findUnique")
      .mockImplementation((async (args: unknown) => {
        const answer = await original(args as never);
        lookups += 1;
        if (lookups === 2) {
          usedInsideTheWindow = true;
          await markUsed(rotated.bundle.accessToken);
        }
        return answer;
      }) as never);

    const replay = await rotate(pair.refreshToken);
    spy.mockRestore();

    expect(usedInsideTheWindow).toBe(true);
    expect(replay).toEqual({ ok: false, reason: "already_used" });
    expect(await bearerVerdict(rotated.bundle.accessToken)).toBe("revoked");
    expect(await liveFamily(user.id)).toHaveLength(0);
  });
});
