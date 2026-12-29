/**
 * The last-working memo of the provider runner.
 *
 * The cache: a provider that worked on the last call gets first crack on the
 * next, so a lapsed sign-in does not re-burn its 401 on every request for the
 * next hour. In-process (per worker), keyed by `userId`, TTL 1h. It stays out
 * of the durable health ledger on purpose: the ledger already shares the
 * load-bearing signal across workers (`resolveChainOrder`), and the worst
 * case of this soft reorder is one redundant first hop per worker per hour.
 */
import type { ProviderChainType } from "./provider-chain";
import type { ProviderChainResolved } from "./provider-runner";

const LAST_WORKING_TTL_MS = 60 * 60 * 1000; // 1h

interface CacheEntry {
  providerType: ProviderChainType;
  expiresAt: number;
}

const lastWorkingCache = new Map<string, CacheEntry>();

/** Test-only entry-point: empty the in-memory cache between cases. */
export function clearLastWorkingProviderCache(): void {
  lastWorkingCache.clear();
}

/**
 * Fetch the cached "last working provider" for the user, or null if
 * none is cached or the entry has expired. Reads consult `Date.now()`
 * so test code can manipulate `vi.useFakeTimers()` to exercise TTL.
 */
export function getLastWorkingProvider(
  userId: string,
): ProviderChainType | null {
  const entry = lastWorkingCache.get(userId);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    lastWorkingCache.delete(userId);
    return null;
  }
  return entry.providerType;
}

/**
 * Drop one user's "last working provider" memo. Called when the person saves
 * a new chain: the memo reorders the chain they just arranged, and a provider
 * they removed or disabled must not keep leading it for up to an hour.
 */
export function forgetLastWorkingProvider(userId: string): void {
  lastWorkingCache.delete(userId);
}

export function rememberWorkingProvider(
  userId: string,
  { providerType, pinned }: ProviderChainResolved,
): void {
  if (pinned) return;
  lastWorkingCache.set(userId, {
    providerType,
    expiresAt: Date.now() + LAST_WORKING_TTL_MS,
  });
}

/** Try the cached "last working" provider first. A cold cache, an unknown
 *  provider or a capability's pinned chain (#1404) keeps the order. */
export function applyLastWorkingCache(
  userId: string,
  providers: ProviderChainResolved[],
): ProviderChainResolved[] {
  const cached = getLastWorkingProvider(userId);
  if (!cached || providers.some((p) => p.pinned)) return providers;
  const idx = providers.findIndex((p) => p.providerType === cached);
  if (idx <= 0) return providers; // not present, or already first
  return [providers[idx], ...providers.filter((_, i) => i !== idx)];
}
