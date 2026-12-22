/**
 * `docs/api/mcp-capabilities.md` lists every tool the server registers, and
 * a module gate it names is one the tool keeps.
 *
 * The catalogue is hand-written, so a new tool or a dropped gate leaves it
 * behind without anything failing: three tools went unlisted and two rows
 * named a gate their tools do not have. This reads the read and write
 * registries and the catalogue's tables, and runs each tool whose row says
 * "Gated on the `X` module" with `X` switched off, which has to answer
 * `module_disabled` before any table is read.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const disabled = new Set<string>();

vi.mock("@/lib/modules/gate", () => ({
  isModuleEnabled: vi.fn(async (_u: string, key: string) => !disabled.has(key)),
}));
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/logging/context", () => ({ annotate: vi.fn() }));

process.env.APP_URL = "http://localhost";

import { MCP_TOOLS, MCP_TOOL_NAMES } from "../tools";
import { MCP_WRITE_TOOL_NAMES } from "../write-tools";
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

  const gated = [...tableRows("## Read tools")].flatMap(([name, text]) => {
    const claim = /Gated on the (?:opt-in )?`([a-zA-Z]+)` module/.exec(text);
    return claim ? [[name, claim[1]] as const] : [];
  });

  it("finds the module gates it checks", () => {
    expect(gated.length).toBeGreaterThanOrEqual(3);
  });

  it.each(gated)(
    "%s answers module_disabled with the %s module off",
    async (name, module) => {
      const tool = MCP_TOOLS.find((t) => t.name === name);
      expect(tool).toBeDefined();
      disabled.add(module);
      await expect(tool!.run(ctx, {})).resolves.toMatchObject({
        present: false,
        reason: "module_disabled",
      });
    },
  );
});
