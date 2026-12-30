/**
 * The stale-serve rule of the server cache, frozen.
 *
 *  1. A stale-while-revalidate read names the reader's local day. `wrapSwr`,
 *     `cachedSwr` and `cachedSwrWithMeta` take a `DayCellKey`, and only
 *     `dayCellKey` makes one, so a cell computed on day D is a different key
 *     on D+1 and never serves past local midnight, fresh or stale.
 *  2. A write deletes the cells it changed. Nothing in the invalidators
 *     marks a cell stale, so the first read after a sync is never the
 *     pre-sync body.
 *
 * Stale serving is left with one job: clock drift inside one local day with
 * no new data.
 */
import { describe, expect, it } from "vitest";

import {
  cached,
  cachedSwr,
  caches,
  dayCellKey,
  ServerCache,
  type DayCellKey,
} from "@/lib/cache/server-cache";
import { PROCESS_CACHE_MAX_TTL_MS } from "@/lib/cache/ttl-ceiling";

import { readSourceFolder } from "./helpers/source-files";

const FILES = readSourceFolder("src", {
  floor: 3000,
  include: (rel) =>
    !rel.startsWith("generated/") &&
    !rel.includes("__tests__") &&
    !/\.test\.tsx?$/.test(rel),
}).map(([rel, text]) => ({ rel, text }));

// Never called: `pnpm typecheck` fails when a plain string is accepted
// again, because the `@ts-expect-error` lines would then be unused.
async function plainStringKeysDoNotCompile(cache: ServerCache<number>) {
  // @ts-expect-error — a stale-serveable read must name the day.
  await cachedSwr(cache, "user-1|cell", async () => 1);
  // @ts-expect-error — the same for the primitive.
  await cache.wrapSwr("user-1|cell", async () => 1);
  const key: DayCellKey = dayCellKey("user-1|cell", "Europe/Berlin");
  await cachedSwr(cache, key, async () => 1);
  // @ts-expect-error — a bucket whose entries outlive a minute without SWR
  // takes a day-bound key too.
  await cached(caches.medicationsIntake, "user-1|compliance|30", async () => 1);
}
void plainStringKeysDoNotCompile;

describe("server cache: a stale serve never crosses a day or a write", () => {
  it("only dayCellKey makes a DayCellKey", () => {
    const casts = FILES.filter((f) => /as DayCellKey\b/.test(f.text)).map(
      (f) => f.rel,
    );
    // The one cast is the maker's own; an empty list would mean the matcher
    // went blind, not that the rule holds.
    expect(casts).toEqual(["lib/cache/server-cache.ts"]);
  });

  it("no invalidation marks a cell stale; every one deletes", () => {
    const marking = FILES.filter((f) => /markStale/.test(f.text)).map(
      (f) => f.rel,
    );
    expect(marking).toEqual([]);

    const invalidate = FILES.find((f) => f.rel === "lib/cache/invalidate.ts");
    expect(invalidate).toBeDefined();
    const ops = [...invalidate!.text.matchAll(/caches\.\w+\.(\w+)\(/g)].map(
      (m) => m[1],
    );
    expect(ops.length).toBeGreaterThan(10);
    expect(new Set(ops)).toEqual(new Set(["deleteByPrefix"]));
  });

  it("names the reader's local day, across both DST switches", () => {
    const at = (iso: string) =>
      dayCellKey("u|cell", "Europe/Berlin", new Date(iso));
    // Same local day: one cell.
    expect(at("2026-06-02T08:00:00Z")).toBe(at("2026-06-02T21:59:59Z"));
    // Local midnight, not UTC midnight.
    expect(at("2026-06-02T21:59:59Z")).not.toBe(at("2026-06-02T22:00:00Z"));
    expect(at("2026-06-02T22:00:00Z")).toBe(at("2026-06-02T23:59:59Z"));
    // Spring forward (29 March) and fall back (25 October).
    expect(at("2026-03-28T22:59:59Z")).not.toBe(at("2026-03-28T23:00:00Z"));
    expect(at("2026-10-25T22:59:59Z")).not.toBe(at("2026-10-25T23:00:00Z"));
    expect(at("2026-10-24T21:59:59Z")).not.toBe(at("2026-10-24T22:00:00Z"));
  });

  it("every bucket outside the layouts lives at most a minute, or names the day", () => {
    // The layouts change only on a save, which deletes them; nothing in them
    // depends on the day. Every other bucket either reads through `wrapSwr`
    // (a `DayCellKey` by type), keeps a fresh minute at most, or is typed
    // `ServerCache<_, DayCellKey>` (frozen by the `@ts-expect-error` above).
    const LAYOUTS = [
      "dashboardWidgets",
      "insightsLayout",
      "medicationListLayout",
    ];
    const DAY_TYPED = ["medicationsIntake"];
    const SWR = [
      "analytics",
      "medications",
      "achievements",
      "medicationCompliance",
      "moodInsights",
      "insightsTargets",
      "insightsDerived",
    ];
    const long = Object.entries(caches)
      .filter(([name]) => !LAYOUTS.includes(name))
      .filter(([, cache]) => {
        const opts = (cache as unknown as { opts: { ttlMs: number } }).opts;
        return opts.ttlMs > 60_000;
      })
      .map(([name]) => name);
    expect(long.length).toBeGreaterThan(0);
    expect(
      long.filter((name) => !DAY_TYPED.includes(name) && !SWR.includes(name)),
    ).toEqual([]);
    // Every fresh TTL is under the ceiling; a split deployment also ends
    // the stale window there (`ServerCache.set`).
    for (const cache of Object.values(caches)) {
      const opts = (cache as unknown as { opts: { ttlMs: number } }).opts;
      expect(opts.ttlMs).toBeLessThanOrEqual(PROCESS_CACHE_MAX_TTL_MS);
    }
  });

  it("every context the score grid and the targets read has a writer that deletes them", () => {
    // Measurement, mood and medication reads are covered by their own
    // invalidators. These are the other sources the derived and target
    // engines import, each with the invalidator its writers call; a new
    // source fails here until it is named with one that reaches the grid.
    const CONTEXT_SOURCES: Record<string, string> = {
      "@/lib/cycle/pregnancy-context": "invalidateUserHealthContext",
      "@/lib/cycle/stored-data": "invalidateUserHealthContext",
      "@/lib/illness/rest-mode": "invalidateUserHealthContext",
      "@/lib/profile/life-circumstances": "invalidateUserProfile",
      "@/lib/profile/life-derived": "invalidateUserProfile",
      "@/lib/profile/sex": "invalidateUserProfile",
    };
    const CONTEXT_DIRS =
      /from "(@\/lib\/(?:cycle|illness|profile|anamnesis|encounters|nutrition|nutrients|seizures|symptoms|treatment-series|labs|vaccinations)\/[^"]+)"/g;
    const imported = new Set<string>();
    for (const f of FILES) {
      if (
        !f.rel.startsWith("lib/insights/derived/") &&
        !f.rel.startsWith("lib/targets/")
      ) {
        continue;
      }
      for (const m of f.text.matchAll(CONTEXT_DIRS)) imported.add(m[1]);
    }
    expect([...imported].sort()).toEqual(Object.keys(CONTEXT_SOURCES).sort());

    const invalidate = FILES.find((f) => f.rel === "lib/cache/invalidate.ts")!;
    const sweepOf = (fn: string) =>
      new RegExp(
        `function ${fn}\\(userId: string\\): void \\{\\s*run\\(\\{ op: "(\\w+)"`,
      ).exec(invalidate.text)?.[1];
    for (const fn of new Set(Object.values(CONTEXT_SOURCES))) {
      const op = sweepOf(fn);
      expect(op, fn).toBeDefined();
      const body = new RegExp(
        `\\n  ${op}: \\([^)]*\\) => \\{([\\s\\S]*?)\\n  \\},`,
      ).exec(invalidate.text)?.[1];
      expect(body, op).toContain("caches.insightsDerived.deleteByPrefix");
      expect(body, op).toContain("caches.insightsTargets.deleteByPrefix");
    }
  });
});
