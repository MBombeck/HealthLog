/**
 * The longest any entry lives, fresh and stale together: fifteen minutes.
 * The cache is process-local
 * (see the module comment), and with `HEALTHLOG_PROCESS_TYPE=web` beside a
 * worker (`docs/self-hosting/scaling.md`) a cloud sync, a file import or a
 * restore runs in the worker, whose write tail invalidates the worker's
 * cache only. The web process serves what it holds until the entry expires,
 * so an entry's whole life is the longest a split deployment can show a
 * number from before a write when the cross-process notice
 * (`cross-process.ts`) does not arrive. A bucket whose fresh and stale
 * windows add up to more is refused at construction; an entry is never
 * servable past the ceiling after its insert.
 */
export const PROCESS_CACHE_MAX_TTL_MS = 15 * 60_000;

/** A TTL as the cache keeps it: never above the ceiling. */
export function cappedTtl(ttlMs: number): number {
  return Math.min(ttlMs, PROCESS_CACHE_MAX_TTL_MS);
}

/** Refuse a cache bucket whose fresh and stale windows exceed the ceiling. */
export function assertBucketTtl(
  ttlMs: number,
  name = "",
  staleTtlMs = 0,
): void {
  if (ttlMs + staleTtlMs > PROCESS_CACHE_MAX_TTL_MS) {
    throw new Error(
      `ServerCache ${name}: ttlMs ${ttlMs} + staleTtlMs ${staleTtlMs} is ` +
        `above the ${PROCESS_CACHE_MAX_TTL_MS} ms ceiling ` +
        `(PROCESS_CACHE_MAX_TTL_MS)`,
    );
  }
}
