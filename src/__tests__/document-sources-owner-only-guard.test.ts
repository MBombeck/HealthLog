/**
 * The document picker's routes (#1038) are owner-only, cookie-only, and stay
 * that way.
 *
 * A connection is the owner's credential to a system outside HealthLog. A
 * delegate or guardian driving it would read the owner's whole Paperless-ngx or
 * Papra archive, which no grant covers; a Bearer (the native client, a script)
 * has no business managing it either. The rule is in two halves, and this file
 * freezes both at every route module under `src/app/api/documents/sources`:
 *
 *   1. the module calls a bare `requireSelfAuth()` itself (no scope, so a
 *      narrow token is refused, and every request acting on another record,
 *      a managed profile's guardian included, is refused 403
 *      `sharing.not_permitted`), and names none of the resolvers that would
 *      admit one: `requireAuth()` admits a managed profile's guardian with the
 *      owner's rights (#1615), the others a delegate or an actor surface;
 *   2. every handler passes the result through `admitDocumentSourceCaller`,
 *      which refuses any transport but the cookie.
 *
 * The integrations list answers the same question for its row: a request
 * acting on another record is neither offered the archive nor shown one.
 *
 * The scan asserts it found the modules it expects, so an empty directory or a
 * moved tree fails rather than passing on nothing.
 *
 * Mutation checks: swap one route's `requireSelfAuth()` for `requireAuth()`
 * or `requireRecordAuth("write", "documents")`, or drop its
 * `admitDocumentSourceCaller` call, and this file fails naming that module.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { stripComments } from "./helpers/source-files";

const ROOT = join(process.cwd(), "src/app/api/documents/sources");

function routeModules(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "route.ts") out.push(full);
    }
  };
  walk(ROOT);
  return out.map((file) => relative(ROOT, file)).sort();
}

const EXPECTED = [
  "[system]/import/route.ts",
  "[system]/route.ts",
  "[system]/search/route.ts",
  "[system]/tags/route.ts",
  "[system]/test/route.ts",
  "route.ts",
];

describe("document-source routes are owner-only and cookie-only", () => {
  const modules = routeModules();

  it("finds exactly the route modules it freezes", () => {
    expect(modules).toEqual(EXPECTED);
  });

  it.each(EXPECTED)(
    "%s resolves a bare requireSelfAuth and no wider resolver",
    (rel) => {
      const source = stripComments(readFileSync(join(ROOT, rel), "utf8"));
      expect(source).toMatch(/\brequireSelfAuth\(\s*\)/);
      expect(source).not.toMatch(/\brequireSelfAuth\(\s*[^)\s]/);
      for (const wider of [
        "requireAuth",
        "requireRecordAuth",
        "requireGuardianAuth",
        "requireActorAuth",
        "requireCookieAuth",
        "requireBearerAuth",
      ]) {
        expect(source, `${rel} names ${wider}`).not.toMatch(
          new RegExp(`\\b${wider}\\b`),
        );
      }
    },
  );

  it.each(EXPECTED)(
    "%s admits every handler through the cookie check",
    (rel) => {
      const source = stripComments(readFileSync(join(ROOT, rel), "utf8"));
      const handlers = source.match(
        /export const (GET|POST|PUT|PATCH|DELETE)\b/g,
      );
      expect(handlers?.length ?? 0).toBeGreaterThan(0);
      const auths = source.match(/await requireSelfAuth\(\s*\)/g) ?? [];
      const admits = source.match(/await admitDocumentSourceCaller\(/g) ?? [];
      expect(auths.length).toBe(handlers!.length);
      expect(admits.length).toBe(handlers!.length);
    },
  );

  it("the cookie check refuses every transport but the cookie", () => {
    const support = stripComments(
      readFileSync(
        join(process.cwd(), "src/lib/documents/sources/route-support.ts"),
        "utf8",
      ),
    );
    expect(support).toContain('auth.authMethod !== "cookie"');
    expect(support).toContain('"documents.sources.browserOnly"');
  });

  it("the integrations list does not offer the row to a request the routes refuse", () => {
    const read = (rel: string) =>
      stripComments(readFileSync(join(process.cwd(), rel), "utf8"));
    const route = read("src/app/api/integrations/overview/route.ts");
    expect(route).toMatch(/actingForAnother:\s*actor\.id\s*!==\s*user\.id/);
    const load = read("src/lib/integrations/overview-load.ts");
    const at = load.indexOf('key === "document-sources"');
    expect(at).toBeGreaterThan(-1);
    const branch = load.slice(at, load.indexOf("const fact", at));
    expect(branch).toMatch(/const stored = !actingForAnother && /);
    expect(branch).toMatch(/connected: stored,/);
    expect(branch).toMatch(/configured: stored,/);
    expect(branch).toMatch(/offered: !actingForAnother && /);
  });
});

/**
 * The document folders (#1617) follow the same rule: a Google Drive service
 * account key, or a folder on this server, is one person's credential to a
 * system outside HealthLog. Every module calls a bare `requireSelfAuth()`,
 * which refuses every request acting on another record, a managed profile's
 * guardian included (`requireAuth()` admits that guardian with the owner's
 * rights, #1615), and passes the result through `admitFolderCaller`, which
 * refuses any transport but the cookie.
 *
 * The scheduled read skips a managed profile's folders, so a folder a guardian
 * stored before the routes refused one is not read with that guardian's key.
 *
 * Mutation check: swap one folder route's `requireSelfAuth()` for
 * `requireAuth()`, drop its `admitFolderCaller` call, or drop the
 * `managedProfileAt` filter from `readDueFolderSources`, and this block fails.
 */
const FOLDERS_ROOT = join(process.cwd(), "src/app/api/documents/folders");

const FOLDERS_EXPECTED = [
  "[kind]/read/route.ts",
  "[kind]/route.ts",
  "route.ts",
];

describe("document-folder routes are owner-only and cookie-only", () => {
  it("finds exactly the route modules it freezes", () => {
    const out: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name === "route.ts") out.push(full);
      }
    };
    walk(FOLDERS_ROOT);
    expect(out.map((file) => relative(FOLDERS_ROOT, file)).sort()).toEqual(
      FOLDERS_EXPECTED,
    );
  });

  it.each(FOLDERS_EXPECTED)(
    "%s resolves every handler with a bare requireSelfAuth, then the cookie check",
    (rel) => {
      const source = stripComments(
        readFileSync(join(FOLDERS_ROOT, rel), "utf8"),
      );
      for (const wider of [
        "requireAuth",
        "requireRecordAuth",
        "requireGuardianAuth",
        "requireActorAuth",
        "requireCookieAuth",
        "requireBearerAuth",
      ]) {
        expect(source, `${rel} names ${wider}`).not.toMatch(
          new RegExp(`\\b${wider}\\b`),
        );
      }
      const handlers = source.match(
        /export const (GET|POST|PUT|PATCH|DELETE)\b/g,
      );
      expect(handlers?.length ?? 0).toBeGreaterThan(0);
      const auths = source.match(/await requireSelfAuth\(\s*\)/g) ?? [];
      const admits = source.match(/await admitFolderCaller\(/g) ?? [];
      expect(auths.length).toBe(handlers!.length);
      expect(admits.length).toBe(handlers!.length);
    },
  );

  it("the cookie check refuses every transport but the cookie", () => {
    const support = stripComments(
      readFileSync(
        join(process.cwd(), "src/lib/documents/folders/route-support.ts"),
        "utf8",
      ),
    );
    expect(support).toContain('auth.authMethod !== "cookie"');
    expect(support).toContain('"documents.folders.browserOnly"');
  });

  it("the scheduled read skips a managed profile's folders", () => {
    const source = stripComments(
      readFileSync(
        join(process.cwd(), "src/lib/documents/folders/read-folder.ts"),
        "utf8",
      ),
    );
    const at = source.indexOf("export async function readDueFolderSources(");
    expect(at).toBeGreaterThan(-1);
    const where = source.slice(at, source.indexOf("orderBy:", at));
    expect(where).toMatch(/user:\s*\{\s*managedProfileAt:\s*null\s*\}/);
  });

  it("the integrations list does not offer the row to a request acting for another record", () => {
    const read = (rel: string) =>
      stripComments(readFileSync(join(process.cwd(), rel), "utf8"));
    const route = read("src/app/api/integrations/overview/route.ts");
    expect(route).toMatch(/actingForAnother:\s*actor\.id\s*!==\s*user\.id/);
    const load = read("src/lib/integrations/overview-load.ts");
    const at = load.indexOf('key === "document-sources"');
    expect(at).toBeGreaterThan(-1);
    const branch = load.slice(at, load.indexOf("const fact", at));
    expect(branch).toMatch(/const stored =\s*!actingForAnother && /);
    expect(branch).toMatch(/connected: stored,/);
    expect(branch).toMatch(/configured: stored,/);
    expect(branch).toMatch(/offered: !actingForAnother && /);
  });
});
