/**
 * Whether a medication is being taken, as every MCP read that names one says
 * it: a running, a planned, a paused, an ended and a course ended today by
 * "End course", through search, fetch and both medication resources. The clock
 * and the zone sit where the UTC day is a different one from the person's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.APP_URL = "https://health.example";

vi.mock("@/lib/logging/context", () => ({ annotate: vi.fn() }));
vi.mock("@/lib/modules/gate", () => ({
  isModuleEnabled: vi.fn(
    async (_u: string, key: string) => key === "medications",
  ),
}));
vi.mock("@/lib/mcp/data-inventory", () => ({
  buildMcpDataInventory: vi.fn(async () => ({ entries: [] })),
}));
vi.mock("@/lib/dashboard/summary-reads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/dashboard/summary-reads")>()),
  readLatestEver: vi.fn(async () => []),
}));
vi.mock("@/lib/mcp/record-search", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mcp/record-search")>()),
  loadRecordCandidates: vi.fn(async () => []),
}));
vi.mock("@/lib/medication-category", () => ({
  resolveMedicationCategories: vi.fn(async () => ({})),
}));
vi.mock("@/lib/links", () => ({
  listTargets: vi.fn(async () => []),
  listTargetsBySource: vi.fn(async () => new Map()),
}));

type Row = Record<string, unknown> & { id: string };
const rows: Row[] = [];
vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: vi.fn(async () => ({ timezone: "Pacific/Auckland" })) },
    medication: {
      findMany: vi.fn(async () => rows),
      findFirst: vi.fn(
        async (args: { where: { id: string } }) =>
          rows.find((r) => r.id === args.where.id) ?? null,
      ),
    },
  },
}));

import { MCP_RESOURCE_TEMPLATES, MCP_RESOURCES } from "../resources";
import { MCP_TOOLS } from "../tools";
import type { McpAuthContext } from "../auth";

const CTX: McpAuthContext = {
  userId: "user-akl",
  tokenId: "t",
  scopes: ["health:read"],
  binding: "user-akl:t",
  canRead: true,
  canWrite: false,
};

const med = (id: string, over: Record<string, unknown>): Row => ({
  id,
  name: id,
  dose: "5mg",
  treatmentClass: "GENERIC",
  asNeeded: false,
  noteEncrypted: null,
  trackIntake: true,
  active: true,
  pausedAt: null,
  startsOn: null,
  endsOn: null,
  endedAt: null,
  schedules: [],
  courses: [],
  ...over,
});
const day = (key: string) => new Date(`${key}T00:00:00.000Z`);

/** id → its status, and the words behind its name. */
const EXPECTED: Record<string, [status: string, words: string | null]> = {
  running: ["current", null],
  planned: ["planned", "starts 2026-07-01"],
  paused: ["paused", "paused since 2026-06-02"],
  switchedOff: ["paused", "paused"],
  ended: ["ended", "ended 2024-05-01"],
  endedToday: ["ended", "ended 2026-06-28"],
  pausedThenOver: ["ended", "ended 2025-01-31"],
};

beforeEach(() => {
  // 22:00 UTC on the 27th is ten in the morning of the 28th in Auckland.
  vi.useFakeTimers({ now: new Date("2026-06-27T22:00:00Z"), toFake: ["Date"] });
  rows.length = 0;
  rows.push(
    med("running", { startsOn: day("2026-01-01") }),
    med("planned", { startsOn: day("2026-07-01") }),
    med("paused", {
      active: false,
      pausedAt: new Date("2026-06-01T20:00:00Z"),
    }),
    med("switchedOff", { active: false }),
    med("ended", { startsOn: day("2024-01-01"), endsOn: day("2024-05-01") }),
    med("endedToday", {
      startsOn: day("2026-01-01"),
      endsOn: day("2026-06-28"),
      endedAt: new Date("2026-06-27T21:00:00Z"),
    }),
    med("pausedThenOver", {
      active: false,
      pausedAt: new Date("2025-01-10T00:00:00Z"),
      endsOn: day("2025-01-31"),
    }),
  );
});
afterEach(() => vi.useRealTimers());

const named = (label: string, words: string | null) =>
  words ? `${label} (${words})` : label;

describe("a medication is never named without its standing", () => {
  it("search names what is not current, and still finds all of it", async () => {
    const { results } = (await MCP_TOOLS.find((t) => t.name === "search")!.run(
      CTX,
      { query: "" },
    )) as { results: Array<{ id: string; title: string }> };
    const titles = Object.fromEntries(results.map((r) => [r.id, r.title]));
    for (const [id, [, words]] of Object.entries(EXPECTED)) {
      expect(titles[`med:${id}`]).toBe(named(`${id} 5mg`, words));
    }
  });

  it("does not match a search on the status words", async () => {
    const { results } = (await MCP_TOOLS.find((t) => t.name === "search")!.run(
      CTX,
      { query: "since" },
    )) as { results: unknown[] };
    expect(results).toEqual([]);
  });

  it("fetch says it in the text and in the metadata", async () => {
    const fetchTool = MCP_TOOLS.find((t) => t.name === "fetch")!;
    for (const [id, [status, words]] of Object.entries(EXPECTED)) {
      const hit = (await fetchTool.run(CTX, { id: `med:${id}` })) as {
        title: string;
        text: string;
        metadata: Record<string, unknown>;
      };
      expect(hit.metadata.status, id).toBe(status);
      expect(hit.title).toBe(named(id, words));
      expect(hit.text).toContain(`Status: ${words ?? status}.`);
    }
  });

  it("both medication resources carry the resolved status", async () => {
    const list = (await MCP_RESOURCES.find(
      (r) => r.uri === "healthlog://medications",
    )!.read(CTX)) as {
      medications: Array<{ name: string; status: string; paused: boolean }>;
    };
    const template = MCP_RESOURCE_TEMPLATES.find(
      (t) => t.name === "medication",
    )!;
    const listed = await template.list!(CTX);
    for (const [id, [status, words]] of Object.entries(EXPECTED)) {
      const row = list.medications.find((m) => m.name === id)!;
      expect(row.status, id).toBe(status);
      expect(row.paused, id).toBe(status === "paused");
      const one = (await template.read(CTX, { id })) as { status: string };
      expect(one.status, id).toBe(status);
      expect(listed.find((l) => l.uri.endsWith(`/${id}`))?.title).toBe(
        named(id, words),
      );
    }
  });
});
