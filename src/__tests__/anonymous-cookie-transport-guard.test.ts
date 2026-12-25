/**
 * An anonymous page that is about to get a cookie it cannot keep must hear so
 * before anything is used up.
 *
 * On plain http:// in a home network the browser drops a `Secure` cookie.
 * `refuseWhenCookieCannotStick` answers such a request before a password is
 * checked, an invitation counted or a one-time link spent. The rule used to
 * hang on the sign-in alone, and the first screen of a fresh server (the setup
 * token) accepted the token and then went nowhere. This sweep finds every
 * route under `/api/auth` that starts a session or sets a cookie, and wants
 * either the refusal or a reason.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { scanSourceMatches } from "./helpers/source-files";

const ROUTES = join(process.cwd(), "src/app/api/auth");

const SETS_A_COOKIE =
  /\bcreateSession\(|\bset\w*Cookie\(|\bshouldEmitSecureCookie\(|\bcompleteLogin\(/g;

const EXEMPT: Record<string, string> = {
  "claim/sso/route.ts":
    "spends nothing; the page goes on to oidc/login, which refuses",
  "codex/device-start/route.ts": "behind a session: the cookie already stuck",
  "native/login/route.ts": "leads to the sign-in page, which refuses",
  "oidc/callback/route.ts": "the start (oidc/login) refuses before the trip",
  "oidc/login/route.ts": "refuses by redirect, from client_proto/client_host",
  "oidc/reproof/route.ts": "behind a session",
  "passkey/login-verify/route.ts": "login-options refuses before the challenge",
  "password/route.ts": "behind a session",
  "registration-status/route.ts": "reports the flag, sets nothing",
};

function filesWith(pattern: RegExp): string[] {
  const hits = scanSourceMatches(ROUTES, pattern, {
    fileFloor: 20,
    matchFloor: 1,
    stripComments: true,
    // Under `me/` the caller is signed in, so the session cookie stuck.
    include: (rel) => rel.endsWith("route.ts") && !rel.startsWith("me/"),
  });
  return [...new Set(hits.map((hit) => hit.file))].sort();
}

describe("anonymous routes that set a cookie", () => {
  it("refuse a page that cannot keep it, or say why they need not", () => {
    const refusing = new Set(filesWith(/\brefuseWhenCookieCannotStick\(/g));
    const setting = filesWith(SETS_A_COOKIE);
    expect(setting).toContain("register/setup/route.ts");
    expect(
      setting.filter((file) => !refusing.has(file) && !(file in EXEMPT)),
    ).toEqual([]);
  });

  it("keeps no exemption for a route that no longer needs one", () => {
    const setting = filesWith(SETS_A_COOKIE);
    expect(Object.keys(EXEMPT).filter((f) => !setting.includes(f))).toEqual([]);
  });
});
