/**
 * Ending an account's sessions goes through one function.
 *
 * Deleting the `session` rows ends the browser and nothing else: the native
 * app's refresh token family, its paired access token, programmatic API
 * tokens and the device's push credentials all survive it. The admin force
 * logout did exactly that, and the app stayed signed in for the rest of its
 * refresh window. Every action that ends a whole account's sessions now runs
 * `destroyAllSessions` (or, inside the account-deletion lock, the same
 * `credentialRevocations` list), and an action that keeps the caller's own
 * credential runs `destroyOtherSessions`.
 *
 * This guard holds every `session.deleteMany` and every raw
 * `DELETE FROM sessions` in `src/` and `scripts/` to the files below, with
 * their counts. A new one fails until it is looked at here: if it ends an
 * account's sign-ins, it belongs in `destroyAllSessions` instead. The operator
 * reset CLI cannot import that function and runs the same list in table form
 * (`credential-revocation-statements.mjs`, held equal to it by
 * `credential-revocation-parity.test.ts`); it used to spell its own five
 * statements, invisible to a walk over `src/` alone.
 */
import { describe, expect, it } from "vitest";
import { join } from "node:path";

import {
  readSource,
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const ROOT = process.cwd();
const SRC = join(ROOT, "src");
const SCRIPTS = join(ROOT, "scripts");
const EXTENSIONS = [".ts", ".tsx", ".mjs"] as const;

const SESSION_DELETERS: Record<string, { deletes: number; why: string }> = {
  "lib/auth/credential-revocations.ts": {
    deletes: 1,
    why: "the one list of statements that ends every credential, run by destroyAllSessions and the account-deletion lock",
  },
  "lib/auth/session.ts": {
    deletes: 3,
    why: "getSession dropping the one expired or unusable row it was handed, destroyOtherSessions (revokes the refresh tokens and paired access tokens in the same transaction) and destroySessionById (one web session the owner picked)",
  },
  "lib/auth/cookie-identity-conflict.ts": {
    deletes: 1,
    why: "the one session row of another account whose cookie rode beside a Bearer token; the token's own account keeps its sign-ins",
  },
  "lib/account-deletion/lifecycle.ts": {
    deletes: 1,
    why: "eraseAccount, right before the account row is deleted and every other credential cascades with it",
  },
  "scripts/disable-mfa.ts": {
    deletes: 1,
    why: "the operator second-factor lockout reset: it ends the sessions, refresh tokens and trusted devices, as the in-app factor removal does; the account is not taken to be compromised, so its share links and printed card stay",
  },
  "scripts/seed-demo.ts": {
    deletes: 1,
    why: "the demo reseed empties the sessions table of the throwaway demo instance",
  },
};

function countDeletes(source: string): number {
  const code = stripComments(source);
  return (
    (code.match(/\bsession\s*\.\s*deleteMany\s*\(/g)?.length ?? 0) +
    (code.match(/\bDELETE\s+FROM\s+"?sessions"?(?=[\s;`"']|$)/gi)?.length ?? 0)
  );
}

describe("ending an account's sessions", () => {
  const found = new Map<string, number>();
  const walked = [
    ...walkSourceFiles(SRC, { floor: 3000, extensions: EXTENSIONS })
      .filter((p) => !p.startsWith("generated/"))
      .map((p) => ({ rel: p, abs: join(SRC, p) })),
    ...walkSourceFiles(SCRIPTS, { floor: 50, extensions: EXTENSIONS }).map(
      (p) => ({ rel: `scripts/${p}`, abs: join(SCRIPTS, p) }),
    ),
  ]
    .filter(({ rel }) => !rel.includes("__tests__"))
    .filter(({ rel }) => !/\.test\.(ts|tsx|mjs)$/.test(rel));
  for (const { rel, abs } of walked) {
    const n = countDeletes(readSourceText(abs));
    if (n > 0) found.set(rel, n);
  }

  it("finds the deletes at all (a matcher that matches nothing is no guard)", () => {
    expect(found.size).toBeGreaterThanOrEqual(3);
    expect(
      countDeletes("await tx.session\n  .deleteMany({ where: { userId } })"),
    ).toBe(1);
    expect(countDeletes("// prisma.session.deleteMany({})")).toBe(0);
    expect(countDeletes('client.query("DELETE FROM sessions")')).toBe(1);
    expect(countDeletes("DELETE FROM sessions_archive")).toBe(0);
    expect([...found.keys()].some((f) => f.startsWith("scripts/"))).toBe(true);
  });

  it("deletes session rows only in the listed places", () => {
    expect(Object.fromEntries(found)).toEqual(
      Object.fromEntries(
        Object.entries(SESSION_DELETERS).map(([f, d]) => [f, d.deletes]),
      ),
    );
  });

  it("routes the admin force logout through destroyAllSessions", () => {
    const route = stripComments(
      readSource(
        "src/app/api/admin/users/[id]/force-logout/route.ts",
        "admin.users.force-logout",
      ),
    );
    expect(route).toMatch(/\bdestroyAllSessions\s*\(/);
  });
});
