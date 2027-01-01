/**
 * The operations that accept one credential where the document default offers
 * two.
 *
 * The document-level `security` says "a Bearer token or a session cookie",
 * and a generator that reads it reaches for the token first. That is right for
 * most of the surface and wrong for two sets of operations:
 *
 *   - cookie only: every `/api/admin/` route (`requireAdmin()` reads the
 *     session and nothing else), token minting, the guardian surfaces, the
 *     re-proof and passkey enrolment flows, and the handlers that refuse a
 *     Bearer caller themselves. A token sent there is answered 401 or 403
 *     whatever its scope;
 *   - Bearer only: the paired Android device's routes, the native step-up
 *     mint and medication ingest, which refuse a session.
 *
 * The admin set is derived from the path, because the gate is. The rest is
 * listed here, and `openapi-transport-guard.test.ts` reads every handler and
 * fails when a handler's transport and this table disagree in either
 * direction, so the list cannot drift from the code it describes.
 */

type Method = "get" | "put" | "post" | "patch" | "delete";

/**
 * Read the session and nothing else (`requireCookieAuth()`,
 * `requireFreshMfa()`). A token is no credential here, so it is answered 401
 * and its scope is never looked at.
 */
const SESSION_GATE: Readonly<Record<string, readonly Method[]>> = {
  "/api/auth/me/passkey-nudge/dismiss": ["post"],
  "/api/auth/me/sso-second-factor": ["put"],
  "/api/auth/native/complete": ["get"],
  "/api/auth/me/trusted-devices": ["get", "delete"],
  "/api/auth/me/trusted-devices/{id}": ["delete"],
  "/api/auth/passkey/register-options": ["post"],
  "/api/auth/passkey/register-verify": ["post"],
  "/api/auth/reproof": ["get", "post"],
  "/api/health-connect/pairing": ["post"],
  "/api/managed-profiles": ["post"],
  "/api/managed-profiles/{id}": ["get", "patch", "delete"],
  "/api/managed-profiles/{id}/activity": ["get"],
  "/api/managed-profiles/{id}/guardians": ["get", "post"],
  "/api/managed-profiles/{id}/guardians/{grantId}": ["delete"],
  "/api/managed-profiles/{id}/handover": ["get", "post", "delete"],
  "/api/tokens/documents": ["post"],
  "/api/tokens/environment-home": ["post"],
  "/api/tokens/measurements": ["get", "post"],
  "/api/tokens/workouts": ["post"],
  "/api/tokens/{id}": ["patch"],
};

/**
 * Pass the general gate first, which resolves either credential, and then
 * refuse a token. A narrow token never gets to that refusal: the gate has
 * already answered 403 for its scope.
 */
const REFUSES_A_TOKEN: Readonly<Record<string, readonly Method[]>> = {
  "/api/account/switch": ["post"],
  "/api/care/feed-subscription": ["get", "post", "patch", "delete"],
  "/api/cycle/feed-subscription": ["get", "post", "patch", "delete"],
  "/api/cycle/feed-subscription/rotate": ["post"],
  "/api/documents/folders": ["get"],
  "/api/documents/folders/{kind}": ["put", "delete"],
  "/api/documents/folders/{kind}/read": ["post"],
  "/api/documents/sources": ["get"],
  "/api/documents/sources/{system}": ["put", "delete"],
  "/api/documents/sources/{system}/import": ["post"],
  "/api/documents/sources/{system}/search": ["get"],
  "/api/documents/sources/{system}/tags": ["get"],
  "/api/documents/sources/{system}/test": ["post"],
  "/api/emergency-card/link": ["get", "post", "delete"],
  "/api/emergency-card/offline": ["get"],
  "/api/emergency-card/wallet": ["post"],
  "/api/emergency-card/wallet/apple": ["post", "patch", "delete"],
};

const BEARER_ONLY: Readonly<Record<string, readonly Method[]>> = {
  "/api/auth/step-up": ["post"],
  "/api/auth/step-up/options": ["post"],
  "/api/health-connect/batch": ["post"],
  "/api/health-connect/state": ["get"],
  "/api/ingest/medication": ["post"],
  "/api/ingest/openscale": ["post"],
};

const COOKIE_SECURITY = [{ cookieAuth: [] }];
const BEARER_SECURITY = [{ bearerAuth: [] }];

/** Whether an operation outside `/api/admin/` never looks at a token's scope. */
export function readsSessionOnly(path: string, method: Method): boolean {
  return SESSION_GATE[path]?.includes(method) ?? false;
}

/** The `security` an operation declares, or `undefined` for the default. */
export function transportSecurity(
  path: string,
  method: Method,
): typeof COOKIE_SECURITY | typeof BEARER_SECURITY | undefined {
  if (
    path.startsWith("/api/admin/") ||
    readsSessionOnly(path, method) ||
    REFUSES_A_TOKEN[path]?.includes(method)
  ) {
    return COOKIE_SECURITY;
  }
  if (BEARER_ONLY[path]?.includes(method)) return BEARER_SECURITY;
  return undefined;
}

/** Every path the tables name, for the guard's stale-entry check. */
export const LISTED_TRANSPORT_PATHS: readonly string[] = [
  ...Object.keys(SESSION_GATE),
  ...Object.keys(REFUSES_A_TOKEN),
  ...Object.keys(BEARER_ONLY),
];

/**
 * Write the transport onto every operation that has one of its own. An
 * operation that opts out of authentication with `security: []` keeps it.
 */
export function withTransport<T extends Record<string, unknown>>(paths: T): T {
  const out: Record<string, unknown> = {};
  for (const [path, item] of Object.entries(paths)) {
    if (typeof item !== "object" || item === null) {
      out[path] = item;
      continue;
    }
    const next: Record<string, unknown> = { ...item };
    for (const method of ["get", "put", "post", "patch", "delete"] as const) {
      const op = next[method] as { security?: unknown[] } | undefined;
      if (!op) continue;
      if (Array.isArray(op.security) && op.security.length === 0) continue;
      const security = transportSecurity(path, method);
      if (security) next[method] = { ...op, security };
    }
    out[path] = next;
  }
  return out as T;
}
