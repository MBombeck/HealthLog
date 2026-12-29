/**
 * Where an API token stands: the one rule, used by every server check that
 * refuses an expired token (Bearer, medication ingest, the idempotency
 * resolver, the measurement hold) and by every list that shows it.
 *
 * Lists used to compare `expiresAt` against the device clock, so a token read
 * as active on one screen and expired on another, and neither had to agree
 * with the server that refuses it. The lists now carry this answer as `state`.
 * Client-safe: no imports.
 */

export const TOKEN_STATES = ["active", "expired", "revoked"] as const;
export type TokenState = (typeof TOKEN_STATES)[number];

/** Expired from the instant `expiresAt` is reached; no expiry never expires. */
export function isTokenExpired(
  expiresAt: Date | null,
  now: Date = new Date(),
): boolean {
  return expiresAt !== null && expiresAt.getTime() <= now.getTime();
}

/** Revoked wins over expired: a revoke is the owner's act, expiry is time. */
export function tokenState(
  token: { revoked: boolean; expiresAt: Date | null },
  now: Date = new Date(),
): TokenState {
  if (token.revoked) return "revoked";
  return isTokenExpired(token.expiresAt, now) ? "expired" : "active";
}
