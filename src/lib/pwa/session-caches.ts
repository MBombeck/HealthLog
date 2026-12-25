import { ACCOUNT_CACHE_NAME_RE } from "@/lib/pwa/sw-cache-policy";

/**
 * What a browser may keep of an account: nothing. Answers live in memory only;
 * the server renders the start page with its data, so a copy on disk would
 * save no time and leave health values on a lost phone.
 */

/**
 * The database releases up to 1.50 kept a copy of the dashboard in, with the
 * date of birth, mood and glucose readable. Deleted at every start, so a
 * browser that still holds one loses it with the first page of this version.
 */
const OLD_DASHBOARD_COPY = "healthlog-query-cache";

export function deleteOldDashboardCopy(): void {
  try {
    globalThis.indexedDB?.deleteDatabase(OLD_DASHBOARD_COPY);
  } catch {
    // A browser that refuses storage altogether holds no copy either.
  }
}

/**
 * Wipe every client-side cache that can hold one account's data: the worker's
 * page cache and the API caches older releases left behind, current and legacy
 * versions alike. The static cache (catalogs, icons) holds nothing of an
 * account and stays, so a sign-in does not download the locale catalog again.
 * The single call for a session END (logout or 401 / expiry redirect), at
 * sign-in, and before a record switch in either direction, where it is awaited
 * ahead of the reload: a wipe racing the navigation sometimes does not happen.
 * Best-effort.
 */
export async function clearOfflineCachesForSessionEnd(): Promise<void> {
  if (typeof caches === "undefined") return;
  try {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => ACCOUNT_CACHE_NAME_RE.test(k))
        .map((k) => caches.delete(k)),
    );
  } catch {
    /* best effort */
  }
}
