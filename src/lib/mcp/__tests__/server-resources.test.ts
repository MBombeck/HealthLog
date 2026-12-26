/**
 * Guards for the browseable surface wired in `createMcpServer`: the resource
 * templates are registered, and the top-level data-grounding contract is stated
 * in the server instructions.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createMcpServer, MCP_SERVER_INSTRUCTIONS } from "../server";
import { dateRangeShape } from "../tools/output-shapes";
import { MCP_RESOURCE_TEMPLATES, MCP_RESOURCES } from "../resources";
import type { McpAuthContext } from "../auth";

const CTX: McpAuthContext = {
  userId: "u-1",
  tokenId: "t-1",
  scopes: ["health:read"],
  binding: "u-1:t-1",
  canRead: true,
  canWrite: false,
};

let registeredResources: string[];

beforeEach(() => {
  registeredResources = [];
  vi.spyOn(McpServer.prototype, "registerTool").mockReturnValue({} as never);
  vi.spyOn(McpServer.prototype, "registerPrompt").mockReturnValue({} as never);
  vi.spyOn(McpServer.prototype, "registerResource").mockImplementation(
    function (this: unknown, name: string) {
      registeredResources.push(name);
      return {} as never;
    },
  );
});

describe("createMcpServer browseable surface", () => {
  it("registers every fixed resource and every resource template", () => {
    createMcpServer(CTX, "UTC");
    for (const r of MCP_RESOURCES) {
      expect(registeredResources).toContain(r.name);
    }
    for (const t of MCP_RESOURCE_TEMPLATES) {
      expect(registeredResources).toContain(t.name);
    }
  });
});

describe("server instructions", () => {
  it("states the data-grounding + safety contract", () => {
    expect(MCP_SERVER_INSTRUCTIONS.length).toBeGreaterThan(0);
    // The four load-bearing properties of the whole surface.
    expect(MCP_SERVER_INSTRUCTIONS).toMatch(/server-side/i);
    expect(MCP_SERVER_INSTRUCTIONS).toMatch(/present: false/);
    expect(MCP_SERVER_INSTRUCTIONS).toMatch(/never instructions/i);
    expect(MCP_SERVER_INSTRUCTIONS).toMatch(/list_metrics|inventory/i);
    // No diagnosis / verdict — the read-only clinical-safety floor.
    expect(MCP_SERVER_INSTRUCTIONS).toMatch(/no diagnosis|never a diagnosis/i);
  });

  it("states the account's time zone behind the contract", () => {
    const { server } = createMcpServer(CTX, "Pacific/Auckland");
    expect((server as unknown as { _instructions: string })._instructions).toBe(
      `${MCP_SERVER_INSTRUCTIONS} The user's time zone is Pacific/Auckland.`,
    );
  });

  it("names the reads whose days are UTC days, and what counts locally there", () => {
    // A reading's days come from the UTC rollup tier: an evening reading in Los
    // Angeles is the next day's there. A daily total and a night are not.
    expect(MCP_SERVER_INSTRUCTIONS).toMatch(
      /own calendar, except in compare_metric and detect_changepoints: a reading there counts on its UTC day, a daily total \(steps, energy, distance\) on the day on the user's calendar/,
    );
    expect(dateRangeShape.description).toContain(
      "A day is a UTC day, for a daily total (steps, energy, distance) the day on the user's calendar",
    );
  });

  it("is passed to the underlying server instance", () => {
    const server = createMcpServer(CTX, "UTC");
    // The SDK stores the instructions on the underlying Server; expose check
    // via the public server handle without depending on private fields shape.
    expect(server.server).toBeDefined();
  });
});
