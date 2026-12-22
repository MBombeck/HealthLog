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
 *   - no component prints a token's raw scopes (`permissions.join`/`.map`);
 *   - every scope the server mints has a chip word, so `ScopeChip` never
 *     falls back to showing nothing for a real token.
 */
import { describe, expect, it } from "vitest";

import { SCOPE_LABEL_KEY } from "@/components/settings/access-table";
import { SCOPE_HEALTH_READ, SCOPE_HEALTH_WRITE } from "@/lib/mcp/scopes";

import { readSource, readSourceFolder } from "./helpers/source-files";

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
const RAW_SCOPES = /\bpermissions\s*\.\s*(?:join|map)\s*\(/;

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

  it("recognises the idioms it exists to refuse", () => {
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
