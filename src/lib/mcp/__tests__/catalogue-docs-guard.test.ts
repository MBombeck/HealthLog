/**
 * `docs/api/mcp-capabilities.md` lists every tool the server registers, and
 * names exactly the module gates each tool keeps.
 *
 * The catalogue is hand-written, so a new tool or a changed gate leaves it
 * behind without anything failing: three tools went unlisted, two rows named
 * a gate their tools do not have, and five gated tools had rows that named
 * none. This reads the read and write registries and the catalogue's tables,
 * derives each read tool's gate by running it with modules switched off, and
 * requires its row to say "Gated on the `X` module" for exactly that gate.
 *
 * `get_cycle` is gated inside the snapshot builder, behind reads this does
 * not stub, so its row words the gate as "cycle tracking" and it is not
 * derived here.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const disabled = new Set<string>();

// The map answers too: every tool result passes the exit that takes out what
// the person keeps from models, and that exit reads it.
vi.mock("@/lib/modules/gate", async () => {
  const { MODULE_KEYS } = await import("@/lib/modules/registry");
  return {
    isModuleEnabled: vi.fn(
      async (_u: string, key: string) => !disabled.has(key),
    ),
    resolveModuleMap: vi.fn(async () =>
      Object.fromEntries(MODULE_KEYS.map((key) => [key, !disabled.has(key)])),
    ),
  };
});
// Every table answers empty, so an ungated tool runs to its end (or fails on
// the empty answer) without leaving a rejected read behind.
vi.mock("@/lib/db", () => {
  const empty = (method: string) =>
    Promise.resolve(
      method === "count" ? 0 : /^find(Unique|First)/.test(method) ? null : [],
    );
  const model = new Proxy({}, { get: (_t, m) => () => empty(String(m)) });
  return {
    prisma: new Proxy(
      {},
      { get: (_t, k) => (String(k).startsWith("$") ? () => empty("") : model) },
    ),
  };
});
vi.mock("@/lib/logging/context", () => ({ annotate: vi.fn() }));

process.env.APP_URL = "http://localhost";

import { MCP_TOOLS, MCP_TOOL_NAMES } from "../tools";
import { MCP_WRITE_TOOL_NAMES } from "../write-tools";
import { MODULE_KEYS } from "@/lib/modules/registry";
import type { McpAuthContext } from "../auth";

const CATALOGUE = readFileSync(
  join(process.cwd(), "docs/api/mcp-capabilities.md"),
  "utf8",
);

/** The rows of the first table under `heading`: tool name and its text. */
function tableRows(heading: string): Map<string, string> {
  const start = CATALOGUE.indexOf(`\n${heading}\n`);
  if (start < 0) throw new Error(`no heading ${heading}`);
  const rows = new Map<string, string>();
  let inTable = false;
  for (const line of CATALOGUE.slice(start + heading.length + 2).split("\n")) {
    const row = /^\|\s*`([a-z_]+)`\s*\|(.*)\|\s*$/.exec(line);
    if (row) {
      inTable = true;
      rows.set(row[1], row[2]);
    } else if (inTable && !line.startsWith("|")) {
      break;
    }
  }
  return rows;
}

const ctx: McpAuthContext = {
  userId: "u-1",
  tokenId: "t-1",
  scopes: ["health:read"],
  binding: "u-1:t-1",
  canRead: true,
  canWrite: false,
};

describe("MCP catalogue", () => {
  beforeEach(() => disabled.clear());

  it("lists every registered read tool, and nothing else", () => {
    const rows = tableRows("## Read tools");
    expect(rows.size).toBeGreaterThanOrEqual(20);
    expect([...rows.keys()].sort()).toEqual([...MCP_TOOL_NAMES].sort());
  });

  it("lists every registered write tool, and nothing else", () => {
    const rows = tableRows("### Write tools");
    expect(rows.size).toBeGreaterThanOrEqual(3);
    expect([...rows.keys()].sort()).toEqual([...MCP_WRITE_TOOL_NAMES].sort());
  });

  /** True when the tool refuses as `module_disabled` with `off` switched off. */
  async function refuses(name: string, off: readonly string[]) {
    const tool = MCP_TOOLS.find((t) => t.name === name)!;
    disabled.clear();
    for (const key of off) disabled.add(key);
    try {
      const result = (await tool.run(ctx, {})) as { reason?: unknown };
      return result?.reason === "module_disabled";
    } catch {
      // The tables are not stubbed: an ungated tool fails on its first read.
      return false;
    } finally {
      disabled.clear();
    }
  }

  /** The module keys whose switch alone makes the tool refuse. */
  async function gatesOf(name: string): Promise<string[]> {
    if (!(await refuses(name, MODULE_KEYS))) return [];
    const gates: string[] = [];
    for (const key of MODULE_KEYS) {
      if (await refuses(name, [key])) gates.push(key);
    }
    return gates;
  }

  const claimed = [...tableRows("## Read tools")].map(([name, text]) => {
    const claim = /Gated on the (?:opt-in )?`([a-zA-Z]+)` module/.exec(text);
    return [name, claim ? [claim[1]] : []] as const;
  });

  it("finds the module gates it checks", () => {
    expect(claimed.filter(([, gates]) => gates.length).length).toBe(8);
  });

  it.each(claimed)("%s names exactly its module gates", async (name, gates) => {
    expect(MCP_TOOLS.some((t) => t.name === name)).toBe(true);
    await expect(gatesOf(name)).resolves.toEqual(gates);
  });
});
