/**
 * Every cookie that carries a sign-in flow's state goes through `host-cookie.ts`.
 *
 * Only the session cookie used to carry the `__Host-` prefix. The SSO state,
 * the pending SSO link, the managed-profile claim, the native handoff state,
 * the setup proof, the trusted device, the Codex device codes and the
 * integration connect states kept bare names, so a page on a sibling host
 * could plant one with `Domain=<parent>` (a planted SSO state finishes the
 * planter's sign-in in a visitor's browser; a planted link cookie names the
 * account an identity is linked to).
 *
 * This guard finds every direct cookie write in `src/` (`cookies.set/delete`,
 * `cookieStore.set/delete`, `(await cookies()).set/delete`) and holds the set
 * to the short list below, each with the reason it keeps its own attributes.
 * A new direct write fails until it is either routed through the helper or
 * listed here. It also fails when a cookie that the helper sets is read by
 * its bare name anywhere, which would miss the prefixed cookie and read
 * exactly the one a sibling host can plant. Receivers under other names (the
 * session cookie module's `store` / `jar`) are outside its matcher.
 */
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  expireHostCookie,
  hostCookieName,
  readHostCookie,
  setHostCookie,
} from "@/lib/auth/host-cookie";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

/** `file first-argument` of each direct write kept, with its reason. */
const DIRECT_WRITES: Record<string, string> = {
  "app/api/auth/oidc/callback/route.ts OIDC_MFA_COOKIE":
    "the second-factor ticket the login page's script reads: not httpOnly and scoped to /auth/login on purpose, so Path=/ would hand it to every page",
  "app/api/c/[token]/unlock/route.ts unlockCookieName(gate.tokenHash)":
    "one share link's unlock, scoped to that link's view path and HMAC-bound to its token: a planted value unlocks nothing",
  "app/c/[token]/route.ts SHARE_VIEW_GATE_COOKIE":
    "the share view's one-hop marker, scoped to that view path and carrying no secret",
  "lib/auth/onboarding-cookie.ts ONBOARDING_COOKIE":
    "a redirect hint the proxy reads; it grants nothing",
  "lib/auth/session.ts ONBOARDING_COOKIE":
    "clears the onboarding redirect hint",
  "lib/auth/mfa-enrollment.ts MFA_ENROLL_COOKIE":
    "a redirect hint the proxy reads to send a signed-in account to second-factor setup; it grants nothing",
  "lib/i18n/locale-cookie.ts LOCALE_COOKIE":
    "the UI language, also written by the browser itself",
};

const WRITE =
  /(?:\bcookies|\bcookieStore|cookies\(\)\))\s*\.\s*(?:set|delete)\s*\(\s*/g;

function sourceFiles(): string[] {
  return walkSourceFiles(SRC, { floor: 3000 })
    .filter((p) => !p.startsWith("generated/"))
    .filter((p) => !p.includes("__tests__"))
    .filter((p) => !/\.test\.tsx?$/.test(p));
}

/** The first argument's text at `from`, up to its top-level comma. */
function firstArgument(code: string, from: number): string {
  let depth = 0;
  for (let i = from; i < code.length; i++) {
    const ch = code[i];
    if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) {
      if (depth === 0) return code.slice(from, i).trim();
      depth--;
    } else if (ch === "," && depth === 0) return code.slice(from, i).trim();
  }
  return code.slice(from).trim();
}

function directWrites(): Set<string> {
  const found = new Set<string>();
  for (const rel of sourceFiles()) {
    const code = stripComments(readSourceText(join(SRC, rel)));
    for (const m of code.matchAll(WRITE)) {
      found.add(`${rel} ${firstArgument(code, m.index + m[0].length)}`);
    }
  }
  return found;
}

describe("flow cookies go through the __Host- helper", () => {
  it("finds direct writes at all (a matcher that matches nothing is no guard)", () => {
    expect(directWrites().size).toBeGreaterThanOrEqual(5);
    const code = '(await cookies()).set(NAME, "v", {});';
    const m = [...code.matchAll(WRITE)][0];
    expect(firstArgument(code, m.index + m[0].length)).toBe("NAME");
  });

  it("writes cookies directly only in the listed places", () => {
    expect([...directWrites()].sort()).toEqual(
      Object.keys(DIRECT_WRITES).sort(),
    );
  });

  it("never reads a helper-set cookie by its bare name", () => {
    const files = sourceFiles().map((rel) => ({
      rel,
      code: stripComments(readSourceText(join(SRC, rel))),
    }));
    const names = new Set<string>();
    for (const { rel, code } of files) {
      if (rel === "lib/auth/host-cookie.ts") continue;
      for (const m of code.matchAll(/\bsetHostCookie\(\s*[^,]+,\s*([^,]+),/g)) {
        names.add(m[1].trim());
      }
    }
    expect(names.size).toBeGreaterThanOrEqual(8);
    const bare: string[] = [];
    for (const { rel, code } of files) {
      for (const name of names) {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        if (new RegExp(`\\.(?:get|has)\\(\\s*${escaped}\\s*\\)`).test(code)) {
          bare.push(`${rel} ${name}`);
        }
      }
    }
    expect(bare).toEqual([]);
  });
});

describe("host-cookie.ts", () => {
  afterEach(() => vi.unstubAllEnvs());

  function jar() {
    const set = vi.fn();
    const values = new Map<string, string>();
    return {
      set,
      get: (name: string) =>
        values.has(name) ? { value: values.get(name)! } : undefined,
      values,
    };
  }

  it("issues __Host- with Secure and Path=/ wherever cookies are Secure", () => {
    vi.stubEnv("SESSION_COOKIE_SECURE", "true");
    const j = jar();
    setHostCookie(j, "flow_state", "v", { maxAge: 600 });
    expect(j.set).toHaveBeenCalledWith("__Host-flow_state", "v", {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      maxAge: 600,
      path: "/",
    });
    expireHostCookie(j, "flow_state", "strict");
    expect(j.set).toHaveBeenLastCalledWith("__Host-flow_state", "", {
      httpOnly: true,
      secure: true,
      sameSite: "strict",
      maxAge: 0,
      path: "/",
    });
  });

  it("reads the prefixed name only, never a planted bare one", () => {
    vi.stubEnv("SESSION_COOKIE_SECURE", "true");
    const j = jar();
    j.values.set("flow_state", "planted");
    expect(readHostCookie(j, "flow_state")).toBeUndefined();
    j.values.set("__Host-flow_state", "own");
    expect(readHostCookie(j, "flow_state")).toBe("own");
  });

  it("keeps the bare name and drops Secure on a plain-HTTP install", () => {
    vi.stubEnv("SESSION_COOKIE_SECURE", "false");
    vi.stubEnv("NODE_ENV", "production");
    expect(hostCookieName("flow_state")).toBe("flow_state");
    const j = jar();
    setHostCookie(j, "flow_state", "v", { maxAge: 60 });
    expect(j.set).toHaveBeenCalledWith("flow_state", "v", {
      httpOnly: true,
      secure: false,
      sameSite: "lax",
      maxAge: 60,
      path: "/",
    });
  });
});
