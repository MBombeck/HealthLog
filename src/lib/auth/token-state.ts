/**
 * Where an API token stands: the one rule, used by every server check that
 * refuses an expired token (Bearer, medication ingest, the idempotency
 * resolver, the measurement hold) and by every list that shows it.
 *
 * Lists used to compare `expiresAt` against the device clock, so a token read
 * as active on one screen and expired on another, and neither had to agree
 * with the server that refuses it. The lists now carry this answer as `state`.
 * Client-safe: imports only scope names.
 */
import { mayLackExpiry } from "@/lib/auth/token-lifetime";

export const TOKEN_STATES = ["active", "expired", "revoked"] as const;
export type TokenState = (typeof TOKEN_STATES)[number];

/** What the rule reads: the date, and the scopes that say if one is needed. */
export interface TokenExpiry {
  expiresAt: Date | null;
  permissions: readonly string[];
}

/** The columns the rule needs, for a query that reads little else. */
export const TOKEN_EXPIRY_SELECT = {
  expiresAt: true,
  permissions: true,
} as const;

/**
 * Expired from the instant `expiresAt` is reached. A token without a date
 * never expires when its scopes allow that (`mayLackExpiry`) and counts as
 * expired when they do not, so a missing date never keeps a sign-in or a
 * reading token alive.
 */
export function isTokenExpired(
  { expiresAt, permissions }: TokenExpiry,
  now: Date = new Date(),
): boolean {
  if (expiresAt === null) return !mayLackExpiry(permissions);
  return expiresAt.getTime() <= now.getTime();
}

/** Revoked wins over expired: a revoke is the owner's act, expiry is time. */
export function tokenState(
  token: TokenExpiry & { revoked: boolean },
  now: Date = new Date(),
): TokenState {
  if (token.revoked) return "revoked";
  return isTokenExpired(token, now) ? "expired" : "active";
}
