import { prisma } from "@/lib/db";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

/**
 * `ApiToken.lastUsedAt`, written at most once a minute per token.
 *
 * The column answers "is this token still in use" on the token lists; a
 * minute of precision answers it. Writing it on every request did not: the
 * native app opens with a few dozen requests on one token at once, and each
 * fired an UPDATE of the same row. Those updates queued on the row lock,
 * every one holding a pooled connection while it waited (up to 700 ms), so
 * the reads of the same burst had to open further connections.
 *
 * Per process: the first request of a token in a minute writes, the rest
 * skip the statement. Several instances behind one database write at most
 * once a minute each.
 *
 * Fire-and-forget: the request never waits for it, and nothing here can
 * fail it. The one exception is a token's first use (`recordFirstTokenUse`),
 * which is written before the request is served.
 */
export const TOKEN_LAST_USED_INTERVAL_MS = 60_000;

/** Bounds the per-process memo; clearing it only costs a few extra writes. */
const MAX_TRACKED_TOKENS = 10_000;

const lastStamp = new Map<string, number>();

export function stampTokenLastUsed(
  tokenId: string,
  nowMs: number = Date.now(),
): void {
  const previous = lastStamp.get(tokenId);
  if (
    previous !== undefined &&
    nowMs - previous < TOKEN_LAST_USED_INTERVAL_MS
  ) {
    return;
  }
  if (lastStamp.size >= MAX_TRACKED_TOKENS) lastStamp.clear();
  lastStamp.set(tokenId, nowMs);

  try {
    fireAndForget(
      () =>
        Promise.resolve(
          prisma.apiToken.update({
            where: { id: tokenId },
            data: { lastUsedAt: new Date(nowMs) },
          }),
        ),
      { action: "auth.token.touch" },
    );
  } catch {
    // A client that cannot even build the statement must not fail the request.
  }
}

const firstUseWrites = new Map<string, Promise<boolean>>();

/**
 * Write a token's first use before the request it serves goes on.
 *
 * "Has this token ever been presented" is read as a fact by the refresh
 * rotation: a consumed refresh token is exchanged once more only while the
 * access token it was rotated into has never been seen
 * (`reissueLostRotation`). A throttled background write cannot carry that, so
 * the first use is awaited: one UPDATE in a token's life. Every later use goes
 * through `stampTokenLastUsed` and its throttle as before. A burst of first
 * requests in one process shares the one write.
 *
 * The write is conditional on the token being live. False means it was
 * revoked between the caller's read and this write (a lost-answer reissue
 * retiring it, or a revocation), and the request must be refused. A database
 * error is not swallowed here: a first use that cannot be recorded is not
 * served.
 */
export function recordFirstTokenUse(
  tokenId: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  const pending = firstUseWrites.get(tokenId);
  if (pending) return pending;
  const write = (async () => {
    const { count } = await prisma.apiToken.updateMany({
      where: { id: tokenId, revoked: false },
      data: { lastUsedAt: new Date(nowMs) },
    });
    if (count > 0) {
      if (lastStamp.size >= MAX_TRACKED_TOKENS) lastStamp.clear();
      lastStamp.set(tokenId, nowMs);
    }
    return count > 0;
  })().finally(() => firstUseWrites.delete(tokenId));
  firstUseWrites.set(tokenId, write);
  return write;
}

/** Test seam: forget every write this process made. */
export function resetTokenLastUsedThrottle(): void {
  lastStamp.clear();
  firstUseWrites.clear();
}
