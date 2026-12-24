/**
 * The one way a cookie that carries a sign-in flow's state is named, set,
 * read and expired.
 *
 * A host under the same registrable domain can write a cookie for this one:
 * a page on `other.example.com` may set `Domain=example.com`, and the browser
 * sends it here alongside, or instead of, the server's own. For the session
 * cookie that is why it is issued as `__Host-…` (`session-cookie.ts`). The
 * flow cookies carry the same kind of authority: a planted SSO state cookie
 * finishes an attacker's sign-in in a visitor's browser, and a planted
 * pending-link cookie names the account an identity gets linked to. A cookie
 * whose name starts with `__Host-` is accepted by the browser only when it is
 * `Secure`, has `Path=/` and carries no `Domain`, so only this exact host can
 * have set it.
 *
 * So wherever cookies are `Secure` (`shouldEmitSecureCookie()`), a flow
 * cookie is issued under `__Host-<name>` with `Path=/`, and read and expired
 * under that name only: falling back to the bare name would read exactly the
 * cookie a sibling host can plant. A plain-HTTP install
 * (`SESSION_COOKIE_SECURE=false`) cannot hold a `__Host-` cookie and keeps
 * the bare name. A flow that was in progress during the upgrade starts again.
 *
 * `src/__tests__/host-cookie-guard.test.ts` holds every other cookie write in
 * `src/` to a short list with its reason. Nothing here imports the database.
 */
import { shouldEmitSecureCookie } from "./secure-cookie";

export const HOST_COOKIE_PREFIX = "__Host-";

interface CookieReader {
  get(name: string): { value: string } | undefined;
}

interface CookieWriter {
  set(
    name: string,
    value: string,
    options: {
      httpOnly: boolean;
      secure: boolean;
      sameSite: "lax" | "strict";
      maxAge: number;
      path: "/";
    },
  ): unknown;
}

export interface HostCookieOptions {
  /** Lifetime in seconds. */
  maxAge: number;
  /** `lax` (default) when the flow comes back on a cross-site redirect. */
  sameSite?: "lax" | "strict";
}

/** The name a flow cookie is issued and read under on this install. */
export function hostCookieName(name: string): string {
  return shouldEmitSecureCookie() ? `${HOST_COOKIE_PREFIX}${name}` : name;
}

/** Set a flow cookie: httpOnly, `Secure` with the prefix, `Path=/`. */
export function setHostCookie(
  jar: CookieWriter,
  name: string,
  value: string,
  options: HostCookieOptions,
): void {
  jar.set(hostCookieName(name), value, {
    httpOnly: true,
    secure: shouldEmitSecureCookie(),
    sameSite: options.sameSite ?? "lax",
    maxAge: options.maxAge,
    path: "/",
  });
}

/** The value of a flow cookie, under the name this install issues. */
export function readHostCookie(
  jar: CookieReader,
  name: string,
): string | undefined {
  return jar.get(hostCookieName(name))?.value;
}

/**
 * Expire a flow cookie. It is overwritten with the attributes it was set
 * with: a browser ignores an overwrite of a `__Host-` cookie that lacks
 * `Secure` or `Path=/`, which a bare delete would send.
 */
export function expireHostCookie(
  jar: CookieWriter,
  name: string,
  sameSite: "lax" | "strict" = "lax",
): void {
  setHostCookie(jar, name, "", { maxAge: 0, sameSite });
}
