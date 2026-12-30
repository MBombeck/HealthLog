import { envFlag } from "@/lib/env";

/**
 * Whether the operator stopped every third-party IP lookup and database
 * download. A value that is neither yes nor no stops them too: no address
 * leaves the host on a guess.
 */
export function ipGeoLookupDisabled(): boolean {
  return envFlag("IP_GEO_LOOKUP_DISABLED", { unreadable: true });
}
