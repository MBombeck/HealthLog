import { redactSecrets } from "@/lib/logging/redact";

/**
 * A page or request address as it may leave for an analytics or error
 * service: the query string and the fragment are cut (a search term, an
 * invitation, a share link's passphrase), and a credential in the path is
 * masked by the same registry the log uses (`PATH_SECRET_PATHS`).
 */
export function telemetryUrl(raw: string): string {
  const bare = raw.split(/[?#]/, 1)[0];
  // The path on its own: some of the registry's prefixes match only where a
  // path starts, which after a host name they would not.
  const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(bare)?.[0] ?? "";
  return origin + redactSecrets(bare.slice(origin.length));
}
