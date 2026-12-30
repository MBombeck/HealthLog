/**
 * Refresh rotation whose answer never reached the device.
 *
 * The server commits a rotation before its answer leaves. A client timeout, a
 * dropped connection or an app suspended mid-request loses that answer, and
 * the device presents the consumed token again on its next refresh. Reuse
 * detection used to read that as a stolen token and revoke the device's
 * family: the phone was signed out for a slow server or a flaky network.
 *
 * The consumed token is now exchanged again while the refresh token it was
 * rotated into has not rotated on. The pair that answer carried is retired,
 * and presenting it afterwards is reuse: whichever side held it, the family
 * goes and the person is told. Real Postgres: the row locks and the
 * transaction are the thing under test.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const signals = vi.hoisted(() => ({
  alarm: vi.fn(async () => {}),
  pushStrip: vi.fn(async () => {}),
}));
vi.mock("@/lib/auth/security-alert", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/security-alert")>()),
  sendSecurityAlert: signals.alarm,
}));
vi.mock("@/lib/devices/signed-out-push", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/devices/signed-out-push")>()),
  afterRefreshRevocation: signals.pushStrip,
}));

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

async function auditActions(userId: string): Promise<string[]> {
  const rows = await getPrismaClient().auditLog.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
    select: { action: true },
  });
  return rows.map((r) => r.action);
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
  signals.alarm.mockClear();
  signals.pushStrip.mockClear();
});

describe("refresh rotation — an answer lost on its way to the device", () => {
  it("exchanges the consumed token again, retires the pair nobody received and audits it", async () => {
    const { user, pair } = await signIn("lost-once");
    const lost = await rotate(pair.refreshToken);
    if (!lost.ok) throw new Error(`rotation failed: ${lost.reason}`);

    // The device never saw `lost`; it presents what it still holds.
    const retry = await rotate(pair.refreshToken);
    if (!retry.ok) throw new Error(`retry refused: ${retry.reason}`);
    expect(retry.recovered).toBe(true);

    expect(await bearerVerdict(retry.bundle.accessToken)).toBe("accepted");
    expect(await bearerVerdict(lost.bundle.accessToken)).toBe("revoked");

    const live = await liveFamily(user.id);
    expect(live.map((r) => r.tokenHash)).toEqual([
      hashToken(retry.bundle.refreshToken),
    ]);
    expect(await auditActions(user.id)).toEqual(["auth.refresh.grace"]);

    // The recovered pair rotates like any other.
    const next = await rotate(retry.bundle.refreshToken);
    expect(next.ok).toBe(true);
  });

  it("keeps the sign-in's date, so its absolute lifetime does not start anew", async () => {
    const { user, pair } = await signIn("lost-old-sign-in");
    const familyStartedAt = new Date(Date.now() - 150 * 86_400_000);
    await getPrismaClient().refreshToken.updateMany({
      where: { userId: user.id },
      data: { familyStartedAt },
    });
    await rotate(pair.refreshToken);
    const retry = await rotate(pair.refreshToken);
    if (!retry.ok) throw new Error(`retry refused: ${retry.reason}`);
    expect(retry.recovered).toBe(true);

    const [live] = await liveFamily(user.id);
    expect(live.familyStartedAt).toEqual(familyStartedAt);
    const end = familyStartedAt.getTime() + 180 * 86_400_000;
    expect(live.expiresAt.getTime()).toBe(end);
  });

  it("answers a repeat of the same replay with the same pair", async () => {
    const { user, pair } = await signIn("lost-twice");
    const lostOne = await rotate(pair.refreshToken);
    const lostTwo = await rotate(pair.refreshToken);
    if (!lostOne.ok || !lostTwo.ok) throw new Error("rotation failed");
    expect(lostTwo.recovered).toBe(true);

    const third = await rotate(pair.refreshToken);
    if (!third.ok) throw new Error(`third refused: ${third.reason}`);
    expect(third.recovered).toBe(true);
    expect(third.bundle.refreshToken).toBe(lostTwo.bundle.refreshToken);
    expect(third.bundle.accessToken).toBe(lostTwo.bundle.accessToken);
    expect(await bearerVerdict(third.bundle.accessToken)).toBe("accepted");
    expect(await liveFamily(user.id)).toHaveLength(1);
  });

  it("RACE: two replays at once both get the same pair and nothing is revoked", async () => {
    const { user, pair } = await signIn("race-two-replays");
    const lost = await rotate(pair.refreshToken);
    if (!lost.ok) throw new Error(`rotation failed: ${lost.reason}`);

    const [a, b] = await Promise.all([
      rotate(pair.refreshToken),
      rotate(pair.refreshToken),
    ]);
    if (!a.ok || !b.ok) {
      throw new Error(`replay refused: ${JSON.stringify([a, b])}`);
    }
    expect(a.bundle.refreshToken).toBe(b.bundle.refreshToken);
    expect(a.bundle.accessToken).toBe(b.bundle.accessToken);
    expect(await bearerVerdict(a.bundle.accessToken)).toBe("accepted");

    const live = await liveFamily(user.id);
    expect(live.map((r) => r.tokenHash)).toEqual([
      hashToken(a.bundle.refreshToken),
    ]);
    const actions = await auditActions(user.id);
    expect(actions).not.toContain("auth.refresh.reuse");
    expect(actions.filter((x) => x === "auth.refresh.grace")).toHaveLength(2);
    expect(signals.alarm).not.toHaveBeenCalled();
    expect(signals.pushStrip).not.toHaveBeenCalled();

    // The pair both answers carried rotates on.
    expect((await rotate(a.bundle.refreshToken)).ok).toBe(true);
  });

  it("RACE: a replay that read its row before another replay committed still gets that replay's pair", async () => {
    const { user, pair } = await signIn("race-stale-replay");
    const lost = await rotate(pair.refreshToken);
    if (!lost.ok) throw new Error(`rotation failed: ${lost.reason}`);

    // The second replay reads the consumed row (still pointing at the pair
    // `lost` carried), then the first replay runs to its commit, then the
    // second one goes on with what it read. `Promise.all` rarely lands here.
    const presentedHash = hashToken(pair.refreshToken);
    const original = prisma.refreshToken.findUnique.bind(prisma.refreshToken);
    let first: Awaited<ReturnType<typeof rotate>> | null = null;
    let armed = true;
    // Prisma's delegate returns a lazy thenable rather than a Promise; the
    // spy's implementation type is widened for that alone.
    const spy = vi
      .spyOn(prisma.refreshToken, "findUnique")
      .mockImplementation((async (args: { where: { tokenHash?: string } }) => {
        const result = await original(args as never);
        if (armed && args.where.tokenHash === presentedHash) {
          armed = false;
          first = await rotate(pair.refreshToken);
        }
        return result;
      }) as never);
    const second = await rotate(pair.refreshToken);
    spy.mockRestore();

    const a = first as Awaited<ReturnType<typeof rotate>> | null;
    if (!a?.ok || !second.ok) {
      throw new Error(`replay refused: ${JSON.stringify([a, second])}`);
    }
    expect(second.bundle.refreshToken).toBe(a.bundle.refreshToken);
    expect(second.bundle.accessToken).toBe(a.bundle.accessToken);
    expect(await bearerVerdict(a.bundle.accessToken)).toBe("accepted");
    expect(await liveFamily(user.id)).toHaveLength(1);
    const actions = await auditActions(user.id);
    expect(actions).not.toContain("auth.refresh.reuse");
    expect(signals.alarm).not.toHaveBeenCalled();
    expect(signals.pushStrip).not.toHaveBeenCalled();
  });

  it("still revokes the family and audits the reuse once the rotated refresh token has rotated on", async () => {
    const { user, pair } = await signIn("rotated-successor");
    const rotated = await rotate(pair.refreshToken);
    if (!rotated.ok) throw new Error(`rotation failed: ${rotated.reason}`);
    const onward = await rotate(rotated.bundle.refreshToken);
    if (!onward.ok) throw new Error(`rotation failed: ${onward.reason}`);

    expect(await rotate(pair.refreshToken)).toEqual({
      ok: false,
      reason: "already_used",
    });
    expect(await bearerVerdict(onward.bundle.accessToken)).toBe("revoked");
    expect(await liveFamily(user.id)).toHaveLength(0);
    expect(await auditActions(user.id)).toEqual(["auth.refresh.reuse"]);
  });

  it("THEFT: a replay that won the window is found out when the device presents its retired pair", async () => {
    const { user, pair } = await signIn("thief-wins-window");
    // The device rotates and receives its pair, but has not sent a request on
    // it yet (the app was suspended right after the answer arrived).
    const device = await rotate(pair.refreshToken);
    if (!device.ok) throw new Error(`rotation failed: ${device.reason}`);

    // A thief holding the consumed token (and the device id, which is no
    // secret) replays it before the device uses its pair.
    const thief = await rotate(pair.refreshToken);
    if (!thief.ok) throw new Error(`thief refused: ${thief.reason}`);
    expect(await bearerVerdict(device.bundle.accessToken)).toBe("revoked");
    expect(signals.alarm).not.toHaveBeenCalled();

    // The device's next refresh presents the pair the server took back.
    expect(await rotate(device.bundle.refreshToken)).toEqual({
      ok: false,
      reason: "already_used",
    });
    expect(await bearerVerdict(thief.bundle.accessToken)).toBe("revoked");
    expect(await liveFamily(user.id)).toHaveLength(0);
    expect(await auditActions(user.id)).toEqual([
      "auth.refresh.grace",
      "auth.refresh.reuse",
    ]);
    expect(signals.alarm).toHaveBeenCalledWith(user.id, "refresh_reuse");
    expect(signals.pushStrip).toHaveBeenCalledWith(user.id);
    // And the thief's pair is dead for good.
    expect(await rotate(thief.bundle.refreshToken)).toEqual({
      ok: false,
      reason: "revoked",
    });
  });

  it("a replay after the device used its new pair is reuse at once", async () => {
    const { user, pair } = await signIn("used-successor");
    const device = await rotate(pair.refreshToken);
    if (!device.ok) throw new Error(`rotation failed: ${device.reason}`);
    // One request on the new access token, its first use written before it
    // is served.
    expect(await bearerVerdict(device.bundle.accessToken)).toBe("accepted");

    expect(await rotate(pair.refreshToken)).toEqual({
      ok: false,
      reason: "already_used",
    });
    expect(await bearerVerdict(device.bundle.accessToken)).toBe("revoked");
    expect(await liveFamily(user.id)).toHaveLength(0);
    expect(await auditActions(user.id)).toEqual(["auth.refresh.reuse"]);
    expect(signals.alarm).toHaveBeenCalledWith(user.id, "refresh_reuse");
  });

  it("RACE: a first use and a replay at once never both win", async () => {
    const { user, pair } = await signIn("race-use-vs-replay");
    const device = await rotate(pair.refreshToken);
    if (!device.ok) throw new Error(`rotation failed: ${device.reason}`);

    const [verdict, replay] = await Promise.all([
      bearerVerdict(device.bundle.accessToken),
      rotate(pair.refreshToken),
    ]);
    if (replay.ok) {
      // The replay locked first: the request on the retired pair is refused.
      expect(verdict).toBe("revoked");
      expect(await auditActions(user.id)).toEqual(["auth.refresh.grace"]);
    } else {
      expect(verdict).toBe("accepted");
      expect(replay).toEqual({ ok: false, reason: "already_used" });
      expect(await liveFamily(user.id)).toHaveLength(0);
    }
  });

  it("RACE: the device rotating its pair while a replay retires it ends the family", async () => {
    const { user, pair } = await signIn("race-rotate-vs-replay");
    const device = await rotate(pair.refreshToken);
    if (!device.ok) throw new Error(`rotation failed: ${device.reason}`);

    const [replay, onward] = await Promise.all([
      rotate(pair.refreshToken),
      rotate(device.bundle.refreshToken),
    ]);
    // Whichever ran first, the other one is reuse and the family is gone.
    expect([replay.ok, onward.ok].filter(Boolean)).toHaveLength(1);
    const failed = replay.ok ? onward : replay;
    expect(failed).toEqual({ ok: false, reason: "already_used" });
    expect(await liveFamily(user.id)).toHaveLength(0);
    expect(await auditActions(user.id)).toContain("auth.refresh.reuse");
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
});
