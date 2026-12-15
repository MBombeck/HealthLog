/**
 * A tool that reads one domain out of the Coach snapshot computes that
 * domain's blocks and no other. Every per-domain read used to run the whole
 * builder, so an MCP client polling `get_sleep` paid for the correlation scan,
 * the trajectory, the derived composites and the memory block on every call,
 * and blocked the event loop while it did. The builder takes the blocks a read
 * slices (`only`) and skips every context read behind the others.
 *
 * The real builder runs here against an empty database; the context-block
 * builders and the correlation engine are spies. The first test is the
 * control: the full build does reach them, so the absences below are not an
 * artefact of the fixture.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({
  correlations: vi.fn(async () => ({ drivers: [], pairsTested: 0 })),
  derived: vi.fn(async () => null),
  trajectory: vi.fn(async () => null),
  memory: vi.fn(async () => null),
  glp1: vi.fn(async () => null),
  cycle: vi.fn(async () => null),
  illness: vi.fn(async () => null),
  labs: vi.fn(async () => null),
  seizures: vi.fn(async () => null),
  visits: vi.fn(async () => null),
  energyBalance: vi.fn(async () => null),
}));

// Every Prisma read answers "nothing stored".
vi.mock("@/lib/db", () => {
  const empty = (method: string) => {
    if (method === "aggregate") {
      return {
        _count: { _all: 0 },
        _min: {},
        _max: {},
      };
    }
    if (method === "count") return 0;
    if (method === "findMany" || method === "groupBy") return [];
    return null;
  };
  const model = new Proxy(
    {},
    { get: (_t, method: string) => async () => empty(method) },
  );
  const prisma = new Proxy(
    {},
    {
      get: (_t, prop: string) =>
        prop.startsWith("$") ? async () => [] : model,
    },
  );
  return { prisma };
});
vi.mock("@/lib/measurements/newest-per-type", async () =>
  (
    await import("@/__tests__/helpers/newest-per-type-mock")
  ).newestPerTypeMock(),
);
vi.mock("@/lib/insights/features", () => ({
  extractFeatures: vi.fn(async () => ({})),
}));
vi.mock("@/lib/modules/gate", async (importActual) => ({
  ...(await importActual<object>()),
  resolveModuleMap: async () => new Proxy({}, { get: () => true }),
  isModuleEnabled: async () => true,
}));
vi.mock("@/lib/cycle/gate", async (importActual) => ({
  ...(await importActual<object>()),
  isCycleAvailableForUser: async () => true,
}));
vi.mock("@/lib/tz/resolver", async (importActual) => ({
  ...(await importActual<object>()),
  resolveUserTimezone: async () => "UTC",
}));
vi.mock("@/lib/i18n/user-locale", () => ({
  resolveLocaleForUser: async () => "en",
}));

vi.mock("@/lib/ai/coach/tools/correlations-read", async (importActual) => ({
  ...(await importActual<object>()),
  readCoachCorrelations: spies.correlations,
}));
vi.mock("@/lib/ai/coach/derived-snapshot", async (importActual) => ({
  ...(await importActual<object>()),
  buildDerivedSnapshotBlock: spies.derived,
}));
vi.mock("@/lib/ai/coach/trajectory-snapshot", () => ({
  buildTrajectorySnapshotBlock: spies.trajectory,
}));
vi.mock("@/lib/ai/coach/memory-snapshot", async (importActual) => ({
  ...(await importActual<object>()),
  buildCoachMemoryBlock: spies.memory,
}));
vi.mock("@/lib/ai/coach/glp1-snapshot", async (importActual) => ({
  ...(await importActual<object>()),
  buildGlp1SnapshotBlock: spies.glp1,
}));
vi.mock("@/lib/ai/coach/cycle-snapshot", async (importActual) => ({
  ...(await importActual<object>()),
  buildCycleSnapshotBlock: spies.cycle,
}));
vi.mock("@/lib/ai/coach/illness-snapshot", async (importActual) => ({
  ...(await importActual<object>()),
  buildIllnessSnapshotBlock: spies.illness,
  buildIllnessScores: async () => null,
}));
vi.mock("@/lib/ai/coach/labs-snapshot", async (importActual) => ({
  ...(await importActual<object>()),
  buildLabsSnapshotBlock: spies.labs,
}));
vi.mock("@/lib/ai/coach/seizures-snapshot", async (importActual) => ({
  ...(await importActual<object>()),
  buildSeizuresSnapshotBlock: spies.seizures,
}));
vi.mock("@/lib/ai/coach/visits-snapshot", async (importActual) => ({
  ...(await importActual<object>()),
  buildVisitsSnapshotBlock: spies.visits,
}));
vi.mock("@/lib/ai/coach/energy-balance-snapshot", async (importActual) => ({
  ...(await importActual<object>()),
  buildEnergyBalanceSnapshotBlock: spies.energyBalance,
}));

import {
  __resetCoachSnapshotCacheForTests,
  buildCoachSnapshot,
} from "@/lib/ai/coach/snapshot";
import { executeCoachTool } from "@/lib/ai/coach/tools/executor";
import { MCP_TOOLS } from "@/lib/mcp/tools";
import { readSourceFolder } from "@/__tests__/helpers/source-files";
import type { McpAuthContext } from "@/lib/mcp/auth";

type Spy = keyof typeof spies;

function called(): Spy[] {
  return (Object.keys(spies) as Spy[])
    .filter((key) => spies[key].mock.calls.length > 0)
    .sort();
}

beforeEach(() => {
  __resetCoachSnapshotCacheForTests();
  for (const spy of Object.values(spies)) spy.mockClear();
});

describe("a slice read computes its own blocks only", () => {
  it("control: the full build reaches the correlation engine and every context block", async () => {
    await buildCoachSnapshot("user-1", { sources: ["sleep", "active_energy"] });
    expect(called()).toEqual((Object.keys(spies) as Spy[]).sort());
  });

  it("MCP get_sleep never runs the correlation engine", async () => {
    const tool = MCP_TOOLS.find((t) => t.name === "get_sleep")!;
    const ctx = {
      userId: "user-1",
      tokenId: "t",
      scopes: ["health:read"],
      binding: "user-1:t",
      canRead: true,
      canWrite: false,
    } as McpAuthContext;
    await tool.run(ctx, { window: "last7days" });
    expect(spies.correlations).not.toHaveBeenCalled();
    expect(called()).toEqual([]);
  });

  // The tool, its arguments, and the context blocks it reads.
  const cases: Array<[string, Record<string, unknown>, Spy[]]> = [
    ["get_sleep", {}, []],
    ["get_glucose_panel", {}, []],
    ["get_workouts", {}, []],
    ["get_metric_series", { metric: "hrv" }, []],
    ["get_medication_compliance", {}, ["glp1"]],
    ["get_labs", {}, ["labs"]],
    ["get_cycle", {}, ["cycle"]],
    ["get_illness_recovery", {}, ["derived", "illness", "trajectory"]],
  ];

  it.each(cases)(
    "Coach %s without a shared build computes only its blocks",
    async (name, args, expected) => {
      await executeCoachTool({
        userId: "user-1",
        name,
        rawArguments: JSON.stringify(args),
      });
      expect(spies.correlations).not.toHaveBeenCalled();
      expect(called()).toEqual([...expected].sort());
    },
  );
});

describe("every tool-side snapshot build names its slice", () => {
  // A new tool that calls the builder without `only` (or `sliceOf`, which
  // keeps the shared build whole) brings the full build back.
  const builds = readSourceFolder("src/lib/ai/coach/tools/run", {
    floor: 10,
    include: (rel) => !rel.includes("__tests__"),
  }).flatMap(([file, source]) =>
    Array.from(
      source.matchAll(/buildCoachSnapshot\(\s*([\s\S]*?)\);/g),
      (m) => ({ file, call: m[1] }),
    ),
  );

  it("finds the builds it guards", () => {
    expect(builds.length).toBeGreaterThan(5);
  });

  it.each(builds.map((b) => [b.file, b.call] as const))(
    "%s passes only or sliceOf",
    (_file, call) => {
      expect(call).toMatch(/\bonly\b|\bsliceOf\(/);
    },
  );
});
