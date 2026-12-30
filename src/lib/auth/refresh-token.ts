/**
 * Refresh-token issuance + rotation.
 *
 * One-time-use semantics: every successful refresh marks the consumed
 * row's `usedAt`, sets `replacedById` to the new row, and sunsets the
 * paired access token — its expiry is pulled in to a few seconds so
 * requests already on the wire finish, without the token outliving its
 * sibling. Reuse of an already-consumed token is treated as a
 * stolen-token signal and revokes the entire token family instantly
 * (caller must log in again), unless nothing of the pair it was exchanged
 * into has been used yet: then the rotation's answer may have been lost on its
 * way to the device, and the token is exchanged once more
 * (`reissueLostRotation`). The pair that answer carried is retired, and
 * presenting it later is read as reuse in its own right.
 */
import { randomBytes } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { auditLog } from "@/lib/auth/audit";
import { hashToken } from "@/lib/auth/hmac";
import { sendSecurityAlert } from "@/lib/auth/security-alert";
import { issueApiToken } from "@/lib/auth/issue-token";
import type { TokenPolicyDecision } from "@/lib/auth/native-client";
import { afterRefreshRevocation } from "@/lib/devices/signed-out-push";
import {
  capAtRefreshFamilyEnd,
  refreshFamilyHardEnd,
} from "@/lib/auth/session-lifetime";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

export interface IssuedRefreshBundle {
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  /**
   * When this sign-in ends for good, however often it is renewed. The same
   * instant on every pair of a family.
   */
  sessionEndsAt: Date;
}

export interface IssueRefreshOpts {
  userId: string;
  policy: TokenPolicyDecision;
  deviceId?: string | null;
  userAgent?: string | null;
  ipAddress?: string | null;
  /** Token name suffix for the underlying ApiToken row. */
  source: string;
  /**
   * When the family this pair belongs to signed in. A rotation passes the
   * consumed row's value on; a sign-in leaves it out and starts a family now.
   * Neither token of the pair lives past the family's absolute end.
   */
  familyStartedAt?: Date;
}

/**
 * How long an access token stays usable after the refresh token it was paired
 * with has been rotated away.
 *
 * A native client fires several requests at once and rotates in the middle of
 * them: a request that left the device a few hundred milliseconds before the
 * rotation committed still carries the outgoing access token and lands after
 * it. Killing that token at the instant of the commit answered those requests
 * with 401 `revoked`, which a client reads as "re-authenticate" — it then
 * rotates again with the refresh token it just consumed, trips reuse
 * detection, and loses the whole family. Being busy was enough to be signed
 * out.
 *
 * 15 seconds is picked from both ends. Long enough that a request already on
 * the wire over a slow mobile link finishes on the old credential, including a
 * retry; short enough that a leaked access token gains nothing worth having —
 * it was already valid for the seconds before the rotation, and this only
 * carries that same validity a few seconds further, against an access token
 * that lives a day.
 */
export const ACCESS_TOKEN_SUNSET_MS = 15_000;

function generateRefreshTokenSecret(): string {
  return `hlr_${randomBytes(32).toString("hex")}`;
}

/**
 * Issue a fresh access token + refresh token pair. Used by:
 *   - login (password + passkey verify) for native callers
 *   - the /api/auth/refresh rotation endpoint
 */
export async function issueAccessAndRefresh(
  opts: IssueRefreshOpts,
): Promise<IssuedRefreshBundle> {
  return (
    await createPair(
      { ...opts, familyStartedAt: opts.familyStartedAt ?? new Date() },
      prisma,
    )
  ).bundle;
}

type PairWriter = Pick<Prisma.TransactionClient, "apiToken" | "refreshToken">;

/**
 * `issueAccessAndRefresh` on a given client, with the new row's id. The
 * family's start is required here: a renewal that left it out would start the
 * absolute lifetime again.
 */
async function createPair(
  opts: IssueRefreshOpts & { familyStartedAt: Date },
  db: PairWriter,
  secrets?: { access: string; refresh: string },
): Promise<{ bundle: IssuedRefreshBundle; refreshId: string }> {
  if (opts.policy.refreshTokenDays === null) {
    throw new Error(
      "issueAccessAndRefresh called for web policy (no refresh token)",
    );
  }

  const { familyStartedAt } = opts;
  const access = await issueApiToken(
    {
      userId: opts.userId,
      name: `${opts.policy.tokenLabel} ${opts.source} ${new Date().toISOString()}`,
      permissions: ["*"],
      expiresInDays: opts.policy.accessTokenDays,
      notAfter: refreshFamilyHardEnd(familyStartedAt),
      ...(secrets ? { rawToken: secrets.access } : {}),
    },
    db,
  );

  const refresh = secrets?.refresh ?? generateRefreshTokenSecret();
  const refreshHash = hashToken(refresh);
  const accessTokenHash = hashToken(access.token);
  const expiresAt = capAtRefreshFamilyEnd(
    new Date(Date.now() + opts.policy.refreshTokenDays * 24 * 60 * 60 * 1000),
    familyStartedAt,
  );

  const created = await db.refreshToken.create({
    data: {
      userId: opts.userId,
      tokenHash: refreshHash,
      accessTokenHash,
      deviceId: opts.deviceId ?? null,
      expiresAt,
      familyStartedAt,
      userAgent: opts.userAgent ?? null,
      ipAddress: opts.ipAddress ?? null,
    },
    select: { id: true },
  });

  return {
    bundle: {
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt,
      refreshToken: refresh,
      refreshTokenExpiresAt: expiresAt,
      sessionEndsAt: refreshFamilyHardEnd(familyStartedAt),
    },
    refreshId: created.id,
  };
}

/**
 * `family_ended` is a family past its absolute end, read from
 * `familyStartedAt` rather than the row's expiry so a row stored under a longer
 * setting ends on time too; the client signs in again.
 * `expired` and `family_ended` mean time alone ended the token: a row that was
 * exchanged before it ran out is `consumed_expired`, and one presented under
 * another device id is `device_mismatch`, whatever its age.
 * `already_used` is the replay of a consumed token: reuse detection fired and
 * the device family is revoked. `superseded` is the loser of two concurrent
 * rotations of the same live token: nothing was revoked, the winner's pair is
 * live, and the caller must read the credentials the winner stored instead of
 * presenting this token again (which would be a replay).
 */
export type RotationFailureReason =
  | "not_found"
  | "expired"
  | "family_ended"
  | "consumed_expired"
  | "already_used"
  | "superseded"
  | "revoked"
  | "device_mismatch";

export type RotationResult =
  | { ok: true; bundle: IssuedRefreshBundle; recovered?: true }
  | { ok: false; reason: RotationFailureReason };

/**
 * How long after a rotation its consumed token can still be exchanged again
 * (see `reissueLostRotation`). The one place to change it.
 *
 * This is a bound on the risk, not evidence of a lost answer: a device that
 * received its new pair and then stayed switched off for a day has not touched
 * it either. A day is acceptable because no exchange made here goes unnoticed.
 * Whoever held the pair it retires presents that pair's refresh token sooner
 * or later (its access token stops working at once, which sends a client to
 * refresh), and that is read as reuse (`isRetiredUnreceived`): if the replay
 * came from a thief, the family ends and the person is told the next time the
 * real device comes online, however long the window.
 */
export const LOST_ROTATION_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * A refresh row retired by `reissueLostRotation`: revoked without ever having
 * been exchanged, and pointing at the pair issued in its place. Nothing else
 * leaves this combination behind. A rotation sets `usedAt` together with
 * `replacedById`, and every other revocation leaves `replacedById` alone,
 * which is null on a row never exchanged. So a row like this, presented, is
 * a pair the server took back being used anyway: reuse, not a sign-in that
 * was ended on purpose.
 */
function isRetiredUnreceived(row: {
  revokedAt: Date | null;
  usedAt?: Date | null;
  replacedById?: string | null;
}): boolean {
  return (
    row.revokedAt !== null &&
    row.usedAt === null &&
    typeof row.replacedById === "string"
  );
}

/**
 * The secret of a pair issued in place of an unreceived one, derived from the
 * presented token and the retired row under the server's token key.
 *
 * Two replays of the same token at once (a client that gave up after its
 * timeout and asked again while the first request was still running, or the
 * app and an extension side by side) are queued by a row lock. The second
 * finds the pair the first one issued, and since it presents the same token it
 * can derive that very pair and hand it out again, instead of retiring it and
 * leaving the first answer dead. A random secret could not be handed out twice:
 * only its hash is stored. Without the presented token and the key nobody can
 * compute the derived one, so it is as hard to guess as a random one.
 */
function lostRotationSecret(
  prefix: "hlk" | "hlr",
  presented: string,
  retiredId: string,
): string {
  return `${prefix}_${hashToken(`lost-rotation:${prefix}:${retiredId}:${presented}`)}`;
}

type ReplayRow = {
  id: string;
  userId: string;
  deviceId: string | null;
  usedAt: Date | null;
  replacedById: string | null;
  familyStartedAt: Date;
  userAgent: string | null;
  ipAddress: string | null;
};

type ReplayInput = {
  policy: TokenPolicyDecision;
  deviceId?: string | null;
  userAgent?: string | null;
  ipAddress?: string | null;
};

/**
 * The pair an earlier replay of this same token issued, when the successor
 * is that pair: it is handed out again unchanged. Null when the successor is
 * anything else.
 */
async function pairIssuedForThisReplay(
  tx: Prisma.TransactionClient,
  userId: string,
  deviceId: string,
  successor: {
    id: string;
    tokenHash: string;
    accessTokenHash: string;
    expiresAt: Date;
    familyStartedAt: Date;
  },
  presented: string,
): Promise<IssuedRefreshBundle | null> {
  const retired = await tx.refreshToken.findFirst({
    where: {
      userId,
      deviceId,
      replacedById: successor.id,
      usedAt: null,
      revokedAt: { not: null },
    },
    select: { id: true },
  });
  if (!retired) return null;
  const refresh = lostRotationSecret("hlr", presented, retired.id);
  const access = lostRotationSecret("hlk", presented, retired.id);
  if (hashToken(refresh) !== successor.tokenHash) return null;
  if (hashToken(access) !== successor.accessTokenHash) return null;
  const accessRow = await tx.apiToken.findUnique({
    where: { tokenHash: successor.accessTokenHash },
    select: { revoked: true, expiresAt: true },
  });
  if (!accessRow || accessRow.revoked || !accessRow.expiresAt) return null;
  if (accessRow.expiresAt.getTime() <= Date.now()) return null;
  return {
    accessToken: access,
    accessTokenExpiresAt: accessRow.expiresAt,
    refreshToken: refresh,
    refreshTokenExpiresAt: successor.expiresAt,
    sessionEndsAt: refreshFamilyHardEnd(successor.familyStartedAt),
  };
}

/**
 * Re-exchange a consumed refresh token whose rotation answer was lost.
 *
 * The server commits a rotation before its answer leaves. When the answer
 * never arrives (the client's timeout fired first, the connection dropped, the
 * system suspended the app mid-request), the device still holds the consumed
 * token and presents it on its next refresh. Reuse detection read that as a
 * stolen token and revoked the device's family, so a slow server or a flaky
 * network signed a phone out with nothing the client could have done better.
 *
 * What decides is that nothing of the successor pair was ever used: the
 * refresh token the consumed one was exchanged into has not been exchanged in
 * turn nor revoked (written in the rotation itself), and its access token has
 * never been presented. The latter is `ApiToken.lastUsedAt`, whose first
 * write `resolveBearerToken` awaits before serving the request
 * (`recordFirstTokenUse`), so "null" means no request was ever served on it.
 * The access row is locked with the rest, so a first use and this decision
 * cannot both win. Besides that, the rotation must be recent
 * (`LOST_ROTATION_WINDOW_MS`) and the token presented under the device id it
 * was issued to. The device id is no proof of anything, since it travels next
 * to the token; it only keeps a replay under another id, or none, on the wide
 * revoke (M-4).
 *
 * The successor pair is retired, a fresh pair is issued in its place, and the
 * consumed token's `replacedById` moves to the new row, so a second lost
 * answer recovers the same way. The retired row points at the new one as
 * well, which marks it (`isRetiredUnreceived`): presenting it later revokes
 * the family. That keeps theft detectable. If a thief's replay wins this
 * path, the real device is cut off and its next refresh with the retired pair
 * raises the alarm; if the device's replay wins it, a thief holding the
 * successor is caught the same way.
 *
 * Everything happens in one transaction behind a row lock on the consumed row
 * (every replay of this token queues there) and on the successor (its own
 * rotation waits for this decision, or this decision sees it). A replay that
 * queued behind another one finds the pair that one issued and hands out the
 * same pair (`pairIssuedForThisReplay`), so two replays at once both succeed
 * with one pair and nothing is revoked.
 *
 * Returns null whenever a condition fails, and the caller then runs reuse
 * detection as before.
 */
async function reissueLostRotation(
  row: ReplayRow,
  presented: string,
  input: ReplayInput,
): Promise<{ bundle: IssuedRefreshBundle; repeated: boolean } | null> {
  const deviceId = row.deviceId;
  if (deviceId === null || input.deviceId !== deviceId) return null;
  if (!row.replacedById || !row.usedAt) return null;
  if (Date.now() - row.usedAt.getTime() > LOST_ROTATION_WINDOW_MS) return null;

  // The usual reuse case needs no transaction: the successor has moved on.
  // Decided again under the lock below.
  //
  // Only `usedAt` ends it here, never `revokedAt`. `row` was read before this
  // call, so `row.replacedById` can be stale: a replay of the same token that
  // committed in between has retired that successor (revoked, `usedAt` left
  // null) and moved the consumed row's pointer to the pair it issued. Read as
  // revoked, a legitimate repeat would land in reuse detection and end the
  // family the first replay just answered. The transaction re-reads the
  // pointer under the lock and decides revocation there. A successor with
  // `usedAt` set rotated on in the ordinary way, and a reissue never moves
  // the pointer off such a row, so that verdict cannot be stale.
  const glance = await prisma.refreshToken.findUnique({
    where: { id: row.replacedById },
    select: { usedAt: true },
  });
  if (!glance || glance.usedAt) return null;

  return prisma.$transaction(async (tx) => {
    const [current] = await tx.$queryRaw<
      { replaced_by_id: string | null; revoked_at: Date | null }[]
    >`SELECT replaced_by_id, revoked_at FROM refresh_tokens WHERE id = ${row.id} FOR UPDATE`;
    if (!current || current.revoked_at || !current.replaced_by_id) return null;
    const successorId = current.replaced_by_id;
    await tx.$queryRaw`SELECT 1 FROM refresh_tokens WHERE id = ${successorId} FOR UPDATE`;
    const successor = await tx.refreshToken.findUnique({
      where: { id: successorId },
      select: {
        id: true,
        tokenHash: true,
        accessTokenHash: true,
        usedAt: true,
        revokedAt: true,
        expiresAt: true,
        familyStartedAt: true,
      },
    });
    if (!successor || successor.usedAt || successor.revokedAt) return null;
    const accessTokenHash = successor.accessTokenHash;
    if (!accessTokenHash) return null;
    // A pair whose access token served a request was received: a replay now
    // is reuse. The lock orders this against that first use's write.
    const [access] = await tx.$queryRaw<
      { revoked: boolean; last_used_at: Date | null }[]
    >`SELECT revoked, last_used_at FROM api_tokens WHERE token_hash = ${accessTokenHash} FOR UPDATE`;
    if (!access || access.revoked || access.last_used_at) return null;

    const again = await pairIssuedForThisReplay(
      tx,
      row.userId,
      deviceId,
      { ...successor, accessTokenHash },
      presented,
    );
    if (again) return { bundle: again, repeated: true };

    const { bundle, refreshId } = await createPair(
      {
        userId: row.userId,
        policy: input.policy,
        deviceId,
        userAgent: input.userAgent ?? row.userAgent,
        ipAddress: input.ipAddress ?? row.ipAddress,
        source: "refresh",
        familyStartedAt: row.familyStartedAt,
      },
      tx,
      {
        access: lostRotationSecret("hlk", presented, successor.id),
        refresh: lostRotationSecret("hlr", presented, successor.id),
      },
    );
    await tx.apiToken.updateMany({
      where: { tokenHash: accessTokenHash },
      data: { revoked: true },
    });
    await tx.refreshToken.updateMany({
      where: { id: successor.id },
      data: { revokedAt: new Date(), replacedById: refreshId },
    });
    await tx.refreshToken.updateMany({
      where: { id: row.id },
      data: { replacedById: refreshId },
    });
    return { bundle, repeated: false };
  });
}

/**
 * Reuse detection: a consumed refresh token presented again, or a pair the
 * server retired presented anyway. Revokes the family and tells the person.
 */
async function revokeFamilyOnReuse(
  row: { userId: string; deviceId: string | null },
  input: { deviceId?: string | null; ipAddress?: string | null },
  presented: "consumed" | "retired",
): Promise<RotationResult> {
  // The blast radius is scoped to the originating device so the
  // legitimate two-device case keeps working — an iPhone dropping into
  // airplane mode shouldn't sign the user out of their iPad. Tokens issued
  // without a device id still revoke user-wide because we can't isolate
  // them safely.
  //
  // Defence-in-depth note: the iOS client always sends X-Device-Id on
  // refresh, so the legitimate path always carries a deviceId. A missing
  // deviceId on a replay is itself a suspicious signal, hence the
  // fall-through to the wider revoke.
  //
  // M-4 hardening: a legitimate device never changes its id mid-family. If
  // the *presented* deviceId is present but differs from the stored row's
  // deviceId, the device-scoped key is client-asserted and would confine the
  // revoke to the attacker's own fabricated id, leaving the victim's family
  // live. Escalate to the user-wide revoke in that case so a stolen token
  // replayed under a spoofed id can't dodge containment.
  const presentedDeviceId = input.deviceId ?? null;
  const storedDeviceId = row.deviceId ?? null;
  const deviceMismatch =
    presentedDeviceId !== null &&
    storedDeviceId !== null &&
    presentedDeviceId !== storedDeviceId;
  const where: { userId: string; revokedAt: null; deviceId?: string } =
    storedDeviceId !== null && !deviceMismatch
      ? { userId: row.userId, revokedAt: null, deviceId: storedDeviceId }
      : { userId: row.userId, revokedAt: null };
  const compromised = await prisma.refreshToken.findMany({ where });
  await prisma.refreshToken.updateMany({
    where,
    data: { revokedAt: new Date() },
  });
  const accessHashes = compromised
    .map((c) => c.accessTokenHash)
    .filter((v): v is string => Boolean(v));
  if (accessHashes.length > 0) {
    await prisma.apiToken.updateMany({
      where: { tokenHash: { in: accessHashes } },
      data: { revoked: true },
    });
  }
  // The person learns a device was signed out for a replayed token; fire and
  // forget, so the refusal does not wait on the dispatcher.
  if (compromised.length > 0) {
    fireAndForget(() => sendSecurityAlert(row.userId, "refresh_reuse"), {
      action: "auth.security_alert.send",
    });
    // The revoked family's device takes no more of the account's pushes.
    await afterRefreshRevocation(row.userId);
  }
  // Under the account, which the route's `auth.token.refresh.failed` row
  // cannot name. `presented` says which token gave the reuse away.
  await auditLog("auth.refresh.reuse", {
    userId: row.userId,
    ipAddress: input.ipAddress ?? null,
    details: { presented, revoked: compromised.length },
  });
  return { ok: false, reason: "already_used" };
}

/**
 * Atomically rotate a refresh token: validate, mark consumed, issue a new
 * pair, sunset the previously-paired access token (see
 * `ACCESS_TOKEN_SUNSET_MS`). Reuse of a consumed token revokes the whole
 * family immediately (defence against stolen refresh tokens).
 */
export async function rotateRefreshToken(input: {
  refreshToken: string;
  policy: TokenPolicyDecision;
  deviceId?: string | null;
  userAgent?: string | null;
  ipAddress?: string | null;
}): Promise<RotationResult> {
  const hash = hashToken(input.refreshToken);
  const row = await prisma.refreshToken.findUnique({
    where: { tokenHash: hash },
  });

  if (!row) return { ok: false, reason: "not_found" };
  if (row.revokedAt) {
    // A pair a lost-answer reissue took back, presented anyway: two parties
    // hold this family. See `isRetiredUnreceived`.
    if (isRetiredUnreceived(row))
      return revokeFamilyOnReuse(row, input, "retired");
    return { ok: false, reason: "revoked" };
  }

  const presentedId = input.deviceId ?? null;
  const storedId = row.deviceId ?? null;
  const wrongDevice = storedId !== null && presentedId !== storedId;

  const pastExpiry = row.expiresAt.getTime() <= Date.now();
  if (
    pastExpiry ||
    refreshFamilyHardEnd(row.familyStartedAt).getTime() <= Date.now()
  ) {
    // "Only ran out" is said of a token nobody exchanged, to the device it was
    // issued to.
    if (row.usedAt) return { ok: false, reason: "consumed_expired" };
    if (wrongDevice) return { ok: false, reason: "device_mismatch" };
    return { ok: false, reason: pastExpiry ? "expired" : "family_ended" };
  }

  if (row.usedAt) {
    // A lost rotation answer is no theft; see `reissueLostRotation`.
    const reissued = await reissueLostRotation(row, input.refreshToken, input);
    if (reissued) {
      await auditLog("auth.refresh.grace", {
        userId: row.userId,
        ipAddress: input.ipAddress ?? null,
        details: { repeated: reissued.repeated },
      });
      return { ok: true, bundle: reissued.bundle, recovered: true };
    }
    return revokeFamilyOnReuse(row, input, "consumed");
  }

  // A live token belongs to the device it was issued to. The M-4 escalation
  // above already treats a mismatched deviceId on a REPLAY as a spoofing
  // signal; the same mismatch on a still-live token is refused outright
  // rather than silently rotated. Without this the reuse-detection scope is
  // only as honest as the caller: a thief could rotate a stolen token under
  // their own fabricated device id, and the resulting family — keyed on the
  // attacker's id, because `issueAccessAndRefresh` below inherits
  // `row.deviceId ?? input.deviceId` — would sit outside the victim device's
  // containment blast radius.
  //
  // A stored null means the row predates per-device issuance, or the client
  // sent no `X-Device-Id` when it signed in: nothing to compare, so it
  // rotates. A stored id must be matched exactly, and an absent header does
  // not match it. It used to: leaving the header out skipped the check, so a
  // thief holding a stolen token rotated it simply by not naming a device. A
  // client that sent its id at sign-in sends it on every refresh, so this
  // locks out nobody who signed in honestly.
  if (wrongDevice) {
    return { ok: false, reason: "device_mismatch" };
  }

  // Issue the new pair first, THEN mark old consumed in a transaction.
  // (Race: if two concurrent refreshes hit the same row, both will try to
  // mark `usedAt`. We use updateMany with a `usedAt: null` guard so only
  // one wins; the loser's new token row is orphaned but harmless because
  // the loser's access token will be revoked alongside it.)
  const bundle = await issueAccessAndRefresh({
    userId: row.userId,
    policy: input.policy,
    deviceId: row.deviceId ?? input.deviceId ?? null,
    userAgent: input.userAgent ?? row.userAgent,
    ipAddress: input.ipAddress ?? row.ipAddress,
    source: "refresh",
    familyStartedAt: row.familyStartedAt,
  });

  // Find the row we just created so we can store its id as replacedById.
  const newHash = hashToken(bundle.refreshToken);
  const newRow = await prisma.refreshToken.findUnique({
    where: { tokenHash: newHash },
    select: { id: true },
  });

  // `revokedAt: null` is part of the guard, not only `usedAt: null`. The row
  // was read as live at the top of this function; a revocation landing between
  // that read and this write — "sign out everywhere", a credential rotation,
  // reuse detection tripped by a sibling — would otherwise be overtaken, and
  // the pair minted a moment ago would be the one live login left on a family
  // the user had just ended.
  const updated = await prisma.refreshToken.updateMany({
    where: { id: row.id, usedAt: null, revokedAt: null },
    data: {
      usedAt: new Date(),
      replacedById: newRow?.id ?? null,
    },
  });

  if (updated.count === 0) {
    // Lost the race: another concurrent refresh consumed this row, or a
    // revocation landed underneath it. Either way, retire what was just minted
    // so no extra valid pair leaks, then say which it was. A revoked family
    // reads as `revoked`, which the client answers with a fresh sign-in. A
    // sibling rotation reads as `superseded`, not `already_used`: nothing was
    // revoked on this path and the winner's pair is live, so telling the
    // client "reuse detected, re-pair" would sign out a healthy device, and a
    // client that retried with this token would trip the real reuse detection
    // and kill the winner's pair.
    await prisma.refreshToken.updateMany({
      where: { tokenHash: newHash },
      data: { revokedAt: new Date() },
    });
    await prisma.apiToken.updateMany({
      where: { tokenHash: hashToken(bundle.accessToken) },
      data: { revoked: true },
    });
    const now = await prisma.refreshToken.findUnique({
      where: { id: row.id },
      select: { revokedAt: true, usedAt: true, replacedById: true },
    });
    // A lost-answer reissue retired this pair while its holder was rotating
    // it: the replay that won came from someone else.
    if (now && isRetiredUnreceived(now))
      return revokeFamilyOnReuse(row, input, "retired");
    return { ok: false, reason: now?.revokedAt ? "revoked" : "superseded" };
  }

  // Best-effort: sunset the access token paired with the consumed refresh, so
  // a leaked access token can't meaningfully outlive its refresh-token
  // sibling. It is a SHORTENED EXPIRY, not a revoke: a request that left the
  // device before this rotation committed must still be served, and
  // `expiresAt <= now` is the verdict a client already knows how to handle
  // (`bearer.ts` answers it with reason `expired`), whereas `revoked` reads as
  // "re-authenticate" and drives the client into a second rotation with the
  // refresh token it just consumed.
  //
  // This grace applies to the ORDINARY rotation only. The reuse-detection path
  // above — a replayed refresh token, a spoofed device id — is the
  // stolen-token defence and keeps revoking the family and its access tokens
  // instantly, with no window. So does `revokeBearerAccessToken` at logout.
  //
  // The write can only ever SHORTEN. `LEAST(expires_at, $1)` takes the minimum
  // inside the single UPDATE, so a token already inside its last seconds is
  // not handed extra life by the very call that retires it, and there is no
  // read-then-write window for a concurrent update to fall into. Postgres
  // `LEAST` skips NULLs, which is the semantics we want for a token carrying
  // no fixed expiry: it gets the window and nothing longer.
  //
  // Raw because Prisma's `updateMany` cannot express a column-referencing
  // expression in `data`. Both values ride as tagged-template parameters.
  if (row.accessTokenHash) {
    const sunsetAt = new Date(Date.now() + ACCESS_TOKEN_SUNSET_MS);
    // The bound value is an ISO-8601 UTC string cast in SQL, not a JS `Date`:
    // a Date parameter is serialised in the process's local zone, and
    // `expires_at` is a zone-less UTC column, so the comparison would shift by
    // the host's offset. `::timestamptz AT TIME ZONE 'UTC'` pins the instant
    // whatever TZ the app process runs under.
    await prisma.$executeRaw`
      UPDATE api_tokens
         SET expires_at = LEAST(
               expires_at,
               ${sunsetAt.toISOString()}::timestamptz AT TIME ZONE 'UTC'
             )
       WHERE token_hash = ${row.accessTokenHash}
         AND revoked = false
    `;
  }

  return { ok: true, bundle };
}

/**
 * Revoke a bearer access token presented at logout (M-2 hardening).
 *
 * `destroySession()` only clears the cookie; for a native/bearer transport
 * that does not round-trip the refresh endpoint, `/api/auth/logout` would
 * otherwise leave the access token valid until expiry. This hashes the raw
 * `hlk_<…>` token, flips the matching `ApiToken.revoked = true`, and
 * revokes its paired `RefreshToken` sibling (matched by `accessTokenHash`)
 * so the whole credential pair dies with the logout.
 *
 * A logout is instant and stays instant: no sunset window applies here. The
 * rotation-time grace exists for requests the client did not choose to
 * abandon; a person signing out chose, and must not keep a live token for a
 * further few seconds.
 *
 * Returns true when a matching live ApiToken row was revoked.
 */
export async function revokeBearerAccessToken(
  rawAccessToken: string,
): Promise<boolean> {
  const accessHash = hashToken(rawAccessToken);
  // The account whose device signs out, read off the paired sign-in.
  const owner = await prisma.refreshToken.findFirst({
    where: { accessTokenHash: accessHash, revokedAt: null },
    select: { userId: true },
  });

  const apiResult = await prisma.apiToken.updateMany({
    where: { tokenHash: accessHash, revoked: false },
    data: { revoked: true },
  });

  // Revoke the paired refresh sibling so a native logout kills both halves
  // of the pair in one call.
  const refreshResult = await prisma.refreshToken.updateMany({
    where: { accessTokenHash: accessHash, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  // Signing out drops the device's push key and relay binding with it.
  if (owner && refreshResult.count > 0) {
    await afterRefreshRevocation(owner.userId);
  }

  return apiResult.count > 0;
}

/**
 * Revoke a refresh token identified by its stored hash (not the raw secret).
 *
 * Replay-containment reach-back for the native OIDC handoff: the handoff row
 * records only `hashToken(refreshToken)` of the pair it issued, never the raw
 * token, so a replay must revoke by hash. Same effect as `revokeRefreshToken`
 * — flip the refresh row and its paired access token — keyed by the hash the
 * caller already holds.
 *
 * Returns true when a live refresh row was revoked.
 */
export async function revokeRefreshTokenByHash(
  refreshTokenHash: string,
): Promise<boolean> {
  const row = await prisma.refreshToken.findUnique({
    where: { tokenHash: refreshTokenHash },
    select: { userId: true, accessTokenHash: true, revokedAt: true },
  });
  if (!row || row.revokedAt) return false;

  const result = await prisma.refreshToken.updateMany({
    where: { tokenHash: refreshTokenHash, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (result.count === 0) return false;

  if (row.accessTokenHash) {
    await prisma.apiToken.updateMany({
      where: { tokenHash: row.accessTokenHash, revoked: false },
      data: { revoked: true },
    });
  }
  await afterRefreshRevocation(row.userId);
  return true;
}

/** Revoke a specific refresh token (logout-on-device).
 *  Also revokes the paired access token so a leaked access token cannot
 *  outlive the refresh-token sibling that the user just killed. */
export async function revokeRefreshToken(
  refreshToken: string,
): Promise<boolean> {
  return revokeRefreshTokenByHash(hashToken(refreshToken));
}
