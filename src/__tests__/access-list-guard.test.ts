/**
 * Access handed out is listed one way: `AccessTable`
 * (`src/components/settings/access-table.tsx`).
 *
 * API tokens, MCP tokens, connected assistants, share links and the admin
 * token overview were four lists that said the same thing four ways: a
 * status badge here, a word in the date column there; raw scope identifiers
 * (`health:read, health:write`) on one card, translated chips on the next;
 * "Never" on one, "—" on another; and each decided expiry by comparing
 * `expiresAt` with the device clock. Now the server resolves a token's
 * `state` and every list renders through the one table.
 *
 * Pinned here:
 *   - every list of handed-out access renders through `AccessTable` and
 *     builds no table, badge or dash of its own;
 *   - nothing under Settings or Admin decides expiry against the device
 *     clock (`new Date(x.expiresAt) <` and its spellings);
 *   - no component prints a token's raw scopes (`permissions.join`/`.map`,
 *     or `{x.scope}` / `{x.permissions}` as a child), and no UI text in any
 *     locale names a scope identifier (`Allow logging (health:write)`);
 *   - every server check of a token's expiry goes through `isTokenExpired`,
 *     the rule the lists' `state` comes from, and no token query takes a
 *     missing date for "no expiry" outside `src/lib/auth/live-tokens.ts`;
 *   - every scope the server mints has a chip word, so `ScopeChips` never
 *     falls back to showing nothing for a real token.
 */
import { describe, expect, it } from "vitest";

import { SCOPE_LABEL_KEY } from "@/components/settings/access-table";
import { locales } from "@/lib/i18n/config";
import { SCOPE_HEALTH_READ, SCOPE_HEALTH_WRITE } from "@/lib/mcp/scopes";

import {
  readSource,
  readSourceFolder,
  readSourceText,
} from "./helpers/source-files";

const LISTS = [
  "src/components/settings/api-section.tsx",
  "src/components/settings/mcp-section.tsx",
  "src/components/settings/sharing-section.tsx",
  "src/components/admin/api-token-overview-section.tsx",
];

/** Lists of handed-out things that still decide expiry on the client. */
const CLIENT_EXPIRY: Record<string, string> = {
  "components/admin/invite-tokens-section.tsx":
    "an invite's expiry; the invite list carries no server state yet",
};

const CLOCK_EXPIRY =
  /new Date\(\s*[\w.?!]*expiresAt\s*\)(?:\.getTime\(\))?\s*(?:<|>|<=|>=)/;
const RAW_SCOPES =
  /\bpermissions\s*\.\s*(?:join|map)\s*\(|(?<!=)\{\s*[\w?.]+\.(?:scope|permissions)\s*\}/;
/** A token's expiry compared by hand instead of through `isTokenExpired`. */
const SERVER_EXPIRY =
  /\b(?:apiToken|token|tok)\??\.expiresAt(?:\.getTime\(\))?\s*(?:<|<=|>|>=)/;

/**
 * A token query that reads a missing date as live, in Prisma or in SQL,
 * whichever of the two conditions comes first.
 */
const NULL_IS_LIVE = new RegExp(
  [
    String.raw`apiToken\b[\s\S]{0,400}?\{\s*expiresAt:\s*null\s*\}\s*,\s*\{\s*expiresAt:\s*\{\s*gte?:`,
    String.raw`apiToken\b[\s\S]{0,400}?\{\s*expiresAt:\s*\{\s*gte?:[^{}]*\}\s*,?\s*\}\s*,\s*\{\s*expiresAt:\s*null\s*\}`,
    String.raw`api_tokens\b[\s\S]{0,400}?expires_at"?\s+IS\s+NULL\s+OR\b`,
    String.raw`api_tokens\b[\s\S]{0,400}?expires_at"?\s*>[^;]{0,120}?\bOR\s+[\w."]*expires_at"?\s+IS\s+NULL`,
  ].join("|"),
  "i",
);
const LIVE_TOKENS = "lib/auth/live-tokens.ts";

const readTree = (dir: string, floor: number) =>
  readSourceFolder(`src/${dir}`, {
    floor,
    include: (p) => !p.includes("__tests__/") && !/\.test\.tsx?$/.test(p),
  }).map(([path, source]) => ({ path: `${dir}/${path}`, source }));

/** Hits of `pattern` per file, as `path` keys. */
const hits = (files: { path: string; source: string }[], pattern: RegExp) =>
  files
    .filter(({ source }) => pattern.test(source))
    .map(({ path }) => path)
    .sort();

describe("access handed out is one list", () => {
  const ui = [
    ...readTree("components/settings", 150),
    ...readTree("components/admin", 40),
  ];
  const components = readTree("components", 800);

  for (const file of LISTS) {
    it(`${file} renders through AccessTable and nothing of its own`, () => {
      const source = readSource(file, "AccessTable");
      expect(source).toMatch(/<AccessTable\b/);
      expect(source).not.toMatch(/<table\b/);
      expect(source).not.toMatch(/<Badge\b/);
      expect(source).not.toMatch(/["'`>]\s*—\s*["'`<]/);
    });
  }

  it("decides no expiry against the device clock in Settings or Admin", () => {
    expect(
      hits(ui, CLOCK_EXPIRY).filter((path) => !(path in CLIENT_EXPIRY)),
    ).toEqual([]);
  });

  it("keeps every client-expiry exception live", () => {
    const live = new Set(hits(ui, CLOCK_EXPIRY));
    for (const path of Object.keys(CLIENT_EXPIRY))
      expect(live.has(path), path).toBe(true);
  });

  it("prints no raw token scopes in any component", () => {
    expect(hits(components, RAW_SCOPES)).toEqual([]);
  });

  it("names no scope identifier in any locale's text", () => {
    const ids = SCOPE_LABEL_KEY.map(([scope]) => scope).filter(
      (scope) => scope !== "*",
    );
    const found: string[] = [];
    const walk = (node: unknown, path: string, locale: string) => {
      if (typeof node === "string") {
        for (const id of ids)
          if (node.includes(id)) found.push(`${locale}:${path} (${id})`);
      } else if (node && typeof node === "object")
        for (const [key, value] of Object.entries(node))
          walk(value, path ? `${path}.${key}` : key, locale);
    };
    for (const locale of locales)
      walk(JSON.parse(readSourceText(`messages/${locale}.json`)), "", locale);
    expect(found).toEqual([]);
  });

  it("checks token expiry on the server only through isTokenExpired", () => {
    const server = [...readTree("lib", 400), ...readTree("app", 400)];
    expect(hits(server, SERVER_EXPIRY)).toEqual([]);
  });

  it("takes a missing date for live in no token query of its own", () => {
    const server = [...readTree("lib", 400), ...readTree("app", 400)];
    expect(
      hits(server, NULL_IS_LIVE).filter((path) => path !== LIVE_TOKENS),
    ).toEqual([]);
  });

  it("recognises the idioms it exists to refuse", () => {
    for (const sample of [
      "prisma.apiToken.count({ where: { revoked: false, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] } })",
      "apiToken: {\n is: { OR: [\n{ expiresAt: null },\n{ expiresAt: { gte: now } }] } }",
      "JOIN api_tokens t ON t.id = d.x\n AND (t.expires_at IS NULL\n OR t.expires_at > now())",
      'FROM "api_tokens" WHERE "expires_at" IS NULL OR "expires_at" > now()',
      "prisma.apiToken.count({ where: { OR: [{ expiresAt: { gt: new Date() } }, { expiresAt: null }] } })",
      "JOIN api_tokens t ON t.id = d.x\n AND (t.expires_at > (${at}::timestamptz AT TIME ZONE 'UTC')\n OR t.expires_at IS NULL)",
      'FROM "api_tokens" WHERE "expires_at" >= now() OR "expires_at" IS NULL',
    ])
      expect(NULL_IS_LIVE.test(sample), sample).toBe(true);
    // The end of a token, and a grant's own open end, are other questions.
    for (const sample of [
      "apiToken: { is: { OR: [{ revoked: true }, { expiresAt: null }, { expiresAt: { lte: now } }] } }",
      "apiToken: { is: { OR: [{ expiresAt: { lte: now } }, { expiresAt: null }] } }",
      "accountGrant.count({ where: { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] } })",
    ])
      expect(NULL_IS_LIVE.test(sample), sample).toBe(false);
    for (const sample of [
      "tok.expiresAt && new Date(tok.expiresAt) < new Date()",
      "new Date(token.expiresAt) <= now",
      "new Date(invite.expiresAt).getTime() <= now.getTime()",
    ])
      expect(CLOCK_EXPIRY.test(sample), sample).toBe(true);
    expect(CLOCK_EXPIRY.test("fmt.dateTime(new Date(link.expiresAt))")).toBe(
      false,
    );
    expect(RAW_SCOPES.test('{tok.permissions.join(", ")}')).toBe(true);
    expect(RAW_SCOPES.test("<span>{conn.scope}</span>")).toBe(true);
    expect(
      RAW_SCOPES.test("<ScopeChips permissions={tok.permissions} />"),
    ).toBe(false);
    for (const sample of [
      "apiToken.expiresAt < new Date()",
      "token.expiresAt.getTime() <= now.getTime()",
      "token?.expiresAt <= now",
    ])
      expect(SERVER_EXPIRY.test(sample), sample).toBe(true);
  });

  it("has a chip word for every scope the server mints", () => {
    const labelled = new Set(SCOPE_LABEL_KEY.map(([scope]) => scope));
    const constants = new Map<string, string>();
    const sources = [...readTree("lib", 400), ...readTree("app", 400)];
    for (const { source } of sources)
      for (const [, name, value] of source.matchAll(
        /export const ([A-Z_]+)\s*=\s*"([^"]+)"/g,
      ))
        constants.set(name, value);

    // The OAuth grant's scope string reaches the connections list as is.
    const minted = new Set<string>([SCOPE_HEALTH_READ, SCOPE_HEALTH_WRITE]);
    for (const { source } of sources)
      for (const [, list] of source.matchAll(/permissions:\s*\[([^\]]*)\]/g))
        for (const item of list.split(",").map((s) => s.trim())) {
          const literal = /^"([^"]+)"$/.exec(item)?.[1];
          const value = literal ?? constants.get(item);
          if (value) minted.add(value);
        }

    expect(minted.size).toBeGreaterThan(6);
    expect([...minted].filter((scope) => !labelled.has(scope))).toEqual([]);
  });
});
