/**
 * Which SparkyFitness instances HealthLog may call.
 *
 * SparkyFitness is self-hosted, and many instances live on the operator's own
 * network. The rule matches Dawarich and Nightscout: a public host is
 * reachable without configuration, a private one only when its exact origin is
 * listed in `SPARKYFITNESS_PRIVATE_ORIGINS` (the shared grant grammar in
 * `@/lib/private-origin-policy`: one `scheme://host[:port]` per entry, comma
 * separated, never a suffix or a range). Request input can never widen it.
 *
 * A SparkyFitness base URL may carry a sub-path behind a reverse proxy. The
 * private grant is matched strictly on the canonical origin; the path is kept
 * as the base the API paths hang off.
 */
import {
  evaluateOriginGrant,
  HTTPS_REQUIRED,
  INVALID_ORIGIN,
  needsHttps,
  originOfUrl,
  parsePrivateOrigins,
  type OriginReason,
} from "@/lib/private-origin-policy";

/**
 * `SPARKYFITNESS_PRIVATE_ORIGINS` holds an entry that is not a valid grant.
 * The message names the redacted entry (scheme and host only) and the reason,
 * so the connect form and logs tell the operator what to edit.
 */
export class SparkyFitnessOriginConfigError extends Error {
  constructor(redactedEntry: string, reason: string) {
    super(
      `Invalid SPARKYFITNESS_PRIVATE_ORIGINS entry "${redactedEntry}": ${reason}`,
    );
    this.name = "SparkyFitnessOriginConfigError";
  }
}

/** The operator's exact-origin grants; throws on a malformed entry. */
export function configuredSparkyFitnessPrivateOrigins(): ReadonlySet<string> {
  return parsePrivateOrigins(
    process.env.SPARKYFITNESS_PRIVATE_ORIGINS,
    (redactedEntry, reason) => {
      throw new SparkyFitnessOriginConfigError(redactedEntry, reason);
    },
  );
}

export interface SparkyFitnessTarget {
  allowed: boolean;
  /** The base URL without a trailing slash, null when the input is unusable. */
  baseUrl: string | null;
  /** The canonical origin of `baseUrl`; the value the private grant matches. */
  origin: string | null;
  privateOriginApproved: boolean;
  reasonCode: OriginReason | typeof HTTPS_REQUIRED | null;
}

/**
 * Resolve a user-supplied SparkyFitness base URL against the operator's grants.
 * Credentials, a query string, or a fragment make the URL unusable
 * (`invalid_origin`): the read-only API key travels in `X-API-Key`, never in
 * the URL. That key is also why a public address has to be `https:`
 * (`https_required`); every request is checked here, not only the connect.
 */
export function evaluateSparkyFitnessUrl(
  value: string,
  privateOrigins: ReadonlySet<string>,
): SparkyFitnessTarget {
  const refused = (
    reasonCode: OriginReason | typeof HTTPS_REQUIRED,
  ): SparkyFitnessTarget => ({
    allowed: false,
    baseUrl: null,
    origin: null,
    privateOriginApproved: false,
    reasonCode,
  });
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return refused(INVALID_ORIGIN);
  }
  if (url.username || url.password || url.search || url.hash) {
    return refused(INVALID_ORIGIN);
  }
  const origin = originOfUrl(value);
  if (!origin) return refused(INVALID_ORIGIN);
  const verdict = evaluateOriginGrant(origin, privateOrigins, value);
  if (verdict.allowed && needsHttps(value, verdict.privateOriginApproved)) {
    return refused(HTTPS_REQUIRED);
  }
  const path = url.pathname.replace(/\/+$/, "");
  return {
    allowed: verdict.allowed,
    baseUrl: verdict.allowed ? `${origin}${path}` : null,
    origin,
    privateOriginApproved: verdict.privateOriginApproved,
    reasonCode: verdict.reasonCode,
  };
}
