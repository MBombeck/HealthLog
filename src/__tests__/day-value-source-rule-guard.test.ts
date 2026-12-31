/**
 * Structural guard: a reader of a day's value for a metric that several
 * sources report goes through the one source-priority rule.
 *
 * The rule is the person's ladder (`loadUserSourcePriority`) and the day
 * picker that applies it: `pickCanonicalSourceRows` over rows or per-source
 * groups, `readDayAggregates` with `sourcePriority`, the rank CASE
 * (`buildSourceRankCase`, `canonicalMeasurementsCte`) in SQL, and the rollup
 * collapse. Two devices reporting the same day's resting heart rate are two
 * estimates of one value: their mean is neither, and the newest row is
 * whichever synced last. The today readings averaged across sources (#1514),
 * the sleep reader that took segments for nights (#1565) and the day totals
 * read as hours (#1459) each slipped past a different reader, because every
 * reader chose for itself.
 *
 * The arms, frozen both ways (a new unlisted match fails, a listed entry
 * that no longer matches fails):
 *
 *   1. Every `readDayAggregates(...)` call in `src/lib` and `src/app` passes
 *      `sourcePriority`. Without it the helper folds every source's readings
 *      into one day. The one call listed folds the worst reading of any
 *      source on purpose.
 *
 *   2. Every file under `lib/{insights,daily,analytics,dashboard,targets,mcp,jobs}`
 *      and `lib/ai/coach` that reads measurement rows itself (Prisma
 *      `measurement.findMany` / `findFirst` / `aggregate` / `groupBy` /
 *      `count`, or SQL `FROM measurements`) applies the rule somewhere in its
 *      code, or is listed with the reason its read is not a day value of a
 *      multi-source metric: a presence probe, a single producer, a reader that
 *      keeps the source on every row for its consumer, a latest-reading lookup
 *      of a type no ladder ranks.
 *
 *   3. The shared row helpers are judged per call, since a file that applies
 *      the rule once otherwise hides every other helper read in it. Every
 *      `readNewestRowsPerType(...)` call passes `ladder`, and every
 *      `readLatestEver(...)` call passes the canonical arm (`priorityJson`),
 *      or the call is listed by file and count: a newest-rows read whose
 *      consumer picks the source per day itself, a latest-ever read that
 *      only dates or probes a type and reads no value.
 *
 *   4. No `measurement.findFirst(...)` in `src/lib` or `src/app` takes the
 *      newest reading of a ranked type (a `RANKED_TYPES` literal, newest
 *      first, no `source` filter). That is a latest reading of any source,
 *      the headline's job: `readLatestCanonical`. A lookup filtered to one
 *      source is that producer's own row and passes.
 *
 *   5. No `measurement.aggregate(...)` in `src/lib` or `src/app` averages or
 *      sums a value without a `source` filter: that blends every device, and
 *      arm 2 passes it in a file that applies the rule elsewhere.
 *
 * Comments are stripped before matching, the matchers are whitespace-tolerant,
 * and floors fail the guard if any arm stops finding anything. The planted
 * cases run each matcher over an offender. It is a tripwire, not a proof: arm
 * 2 judges a file, not each read inside it, so a second Prisma or SQL read
 * added to a file that already applies the rule slips it.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";
import { RANKED_TYPES } from "@/lib/analytics/source-rank-sql";

const SRC = join(process.cwd(), "src");

type Reason =
  | "probe"
  | "single-producer"
  | "per-source"
  | "latest-reading"
  | "window"
  | "worst-of-any-source"
  | "maintenance";

/** Arm 1: `readDayAggregates` calls that fold every source, by file. */
const POOLED_DAY_AGGREGATES: Record<
  string,
  { count: number; reason: Reason; why: string }
> = {
  "lib/illness/safety-floor-check.ts": {
    count: 1,
    reason: "worst-of-any-source",
    why: "the sustained-low safety floor takes each day's worst reading of any device, so a dip one device saw is never hidden behind another device's ladder rank",
  },
};

/** Arm 2: files that read measurement rows without the rule, and why. */
const READERS_WITHOUT_RULE: Record<
  string,
  { reason: Reason; why: string; types?: readonly string[] }
> = {
  "lib/jobs/compaction-tombstone-purge.ts": {
    reason: "maintenance",
    why: "erases tombstones the folds left; no value is read",
  },
  "lib/jobs/dense-intraday-hourly-rebuild.ts": {
    reason: "probe",
    why: "which accounts still hold dense samples to rebuild",
  },
  "lib/jobs/dense-intraday-retention.ts": {
    reason: "maintenance",
    why: "folds each source's samples into that source's own hours",
  },
  "lib/jobs/insight-pregenerate.ts": {
    reason: "probe",
    why: "which types have any row, to skip the cards of the others",
  },
  "lib/jobs/mean-consolidation.ts": {
    reason: "probe",
    why: "which accounts hold rows to consolidate",
  },
  "lib/jobs/measurement-fold-repair.ts": {
    reason: "maintenance",
    why: "rewrites the stored hour of one source from that source's rows",
  },
  "lib/jobs/measurement-tombstone-cleanup.ts": {
    reason: "maintenance",
    why: "erases expired tombstones; no value is read",
  },
  "lib/jobs/note-encryption-backfill.ts": {
    reason: "maintenance",
    why: "encrypts note columns in place; no value is read",
  },
  "lib/jobs/pr-detection.ts": {
    reason: "probe",
    why: "which accounts and types have rows to scan for records",
  },
  "lib/jobs/reaction-line.ts": {
    reason: "per-source",
    why: "the reading that has just arrived, by its own instant, and the arriving night's stage rows, which the session rebuild picks per source",
  },
  "lib/jobs/recovery-score.ts": {
    reason: "probe",
    why: "which accounts have the inputs of a score",
  },
  "lib/jobs/removed-record-repair.ts": {
    reason: "maintenance",
    why: "matches a stored day total with the imported rows it was folded from",
  },
  "lib/jobs/strain-score.ts": {
    reason: "probe",
    why: "which accounts have the inputs of a score",
  },
  "lib/jobs/stress-score.ts": {
    reason: "probe",
    why: "which accounts have the inputs of a score",
  },
  "lib/insights/derived/sleep-rows.ts": {
    reason: "per-source",
    why: "reads each stage row with its source, device and token; every reader rebuilds the night through the writer dedup (`reconstructSleepNights`)",
  },
  "lib/insights/feature-cache.ts": {
    reason: "probe",
    why: "the newest updatedAt of any row, a cache fingerprint; no value is read",
  },
  "lib/insights/recovery-score.ts": {
    reason: "probe",
    why: "the stored readiness of one day, HealthLog's own row; the blend itself reads through `computeReadiness`",
  },
  "lib/insights/score-row.ts": {
    reason: "maintenance",
    why: "whether a reading a stored score rested on was deleted or corrected, any source's; no value is read",
  },
  "lib/insights/daily-results/refresh.ts": {
    reason: "maintenance",
    why: "when each day's readings last changed, any source's; no value is read",
  },
  "lib/insights/recovery-empty-read.ts": {
    reason: "probe",
    why: "whether any device recovery row exists, to explain an empty card",
  },
  "lib/insights/comprehensive-overview/has-records.ts": {
    reason: "probe",
    why: "whether the record has any reading at all, for the empty overview",
  },
  "lib/dashboard/widgets/unavailable-widgets.ts": {
    reason: "probe",
    why: "whether a type has any row at all, to hide a widget without data",
  },
  "lib/insights/strain-effort.ts": {
    reason: "per-source",
    why: "a workout's own effort ratings stamped within its span; the logged rating wins over the watch's estimate, and no day value is formed",
  },
  "lib/insights/strain-persist.ts": {
    reason: "probe",
    why: "the stored strain of one day, HealthLog's own row; the score itself reads through `computeStrainScore`",
  },
  "lib/insights/strain-stale.ts": {
    reason: "maintenance",
    why: "the zone of the stored strain rows around a deleted workout, HealthLog's own rows; no value is read",
  },
  "lib/daily/bp-week-ask.ts": {
    reason: "probe",
    why: "whether a hypertension notification arrived in the last two weeks, one row; no value is read",
  },
  "lib/daily/morning-load.ts": {
    reason: "per-source",
    why: "device scores of the last nights with their source on every row; the card names each device's own score",
  },
  "lib/insights/derived/vascular-age.ts": {
    reason: "latest-reading",
    why: "the newest vascular-age and pulse-wave-velocity readings, written by one scale",
    types: ["VASCULAR_AGE", "PULSE_WAVE_VELOCITY"],
  },
  "lib/dashboard/snapshot.ts": {
    reason: "window",
    why: "the same 30-day glucose panel as lib/analytics/response/glucose.ts, read for the snapshot; its other reads go through the ladder helpers",
  },
  "lib/targets/glucose-read.ts": {
    reason: "window",
    why: "the glucose cards' newest reading per meal context and thirty local days of sums, every reading at its own instant, as lib/analytics/response/glucose.ts reads them",
  },
  "lib/ai/coach/context-reminders.ts": {
    reason: "probe",
    why: "whether a reading of the reminded type arrived after the reminder, to close it; no value is read",
  },
  "lib/ai/coach/tools/availability.ts": {
    reason: "probe",
    why: "whether a domain holds a reading older than the window, to say the window cut it; no value is read",
  },
  "lib/ai/coach/tools/measurement-sample.ts": {
    reason: "window",
    why: "the history extent of a type for the availability answer: how many readings, first and last instant, and their range; no day value",
  },
  "lib/ai/coach/snapshot-blocks/snapshot-reads.ts": {
    reason: "window",
    why: "the 30-day glucose panel as lib/analytics/response/glucose.ts reads it, and the day strain rows, whose native score wins over the computed one as recovery resolves",
  },
  "lib/analytics/response/glucose.ts": {
    reason: "window",
    why: "the 30-day glucose panel over every reading at its own instant, grouped by meal context; spot checks and a sensor are readings of one blood, not two estimates of one day",
  },
};

/** A file applies the rule when its code names one of these. */
const RULE =
  /\b(?:loadUserSourcePriority|pickCanonicalSourceRows|canonicalMeasurements(?:Cte|From)|collapseRollupRowsBySource|buildSourceRankCase|sourcePriority|priorityJson|rankPerSource|rankUnqualified|recoveryLadder|canonicalRowsOfDay|pickCumulativeDaySum|canonicalCumulativeDayTotalsSql|narrowToSourceLadder|readLatestCanonical)\b/;

/** A measurement read of the file's own. */
const RAW_READ =
  /\.measurement\s*\.\s*(?:findMany|findFirst|aggregate|groupBy|count)\s*\(|\bFROM\s+"?measurements"?\s+[a-z]/g;

/** The argument text of every `readDayAggregates(` call in `code`. */
function readDayAggregatesCalls(code: string): string[] {
  return callArgs(code, "readDayAggregates");
}

/** The argument text of every `name(` call in `code`. */
function callArgs(code: string, name: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`\\b${name}\\s*\\(`, "g");
  for (const m of code.matchAll(re)) {
    const start = m.index + m[0].length;
    let depth = 1;
    let i = start;
    while (i < code.length && depth > 0) {
      const ch = code[i];
      if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
      i += 1;
    }
    out.push(code.slice(start, i - 1));
  }
  return out;
}

/** Whether a call's argument text passes the ladder. */
function passesSourcePriority(args: string): boolean {
  return /\bsourcePriority\b/.test(args);
}

const files = walkSourceFiles(SRC, { floor: 1000 }).filter(
  (rel) =>
    (rel.startsWith("lib/") || rel.startsWith("app/")) &&
    !rel.includes("__tests__") &&
    !/\.test\.tsx?$/.test(rel),
);
const code = new Map(
  files.map((rel) => [rel, stripComments(readSourceText(join(SRC, rel)), rel)]),
);

describe("readDayAggregates calls pass the ladder", () => {
  const calls = files.flatMap((rel) =>
    rel === "lib/measurements/day-aggregates.ts"
      ? []
      : readDayAggregatesCalls(code.get(rel)!)
          .filter((a) => a.trim().length > 0)
          .map((args) => ({ file: rel, args })),
  );

  it("finds the calls at all", () => {
    expect(calls.length).toBeGreaterThanOrEqual(8);
  });

  it("folds every source only where it is listed, as often as it is listed", () => {
    const pooled = new Map<string, number>();
    for (const c of calls) {
      if (passesSourcePriority(c.args)) continue;
      pooled.set(c.file, (pooled.get(c.file) ?? 0) + 1);
    }
    expect(Object.fromEntries(pooled)).toEqual(
      Object.fromEntries(
        Object.entries(POOLED_DAY_AGGREGATES).map(([f, a]) => [f, a.count]),
      ),
    );
  });

  it("the matcher catches a planted call without the ladder", () => {
    const planted = `const d = await readDayAggregates({
      userId, type, since,
      timeZone: tz,
    });
    const e = await readDayAggregates({ userId, type, since, timeZone: tz, sourcePriority: p });`;
    const found = readDayAggregatesCalls(planted);
    expect(found).toHaveLength(2);
    expect(found.map(passesSourcePriority)).toEqual([false, true]);
  });
});

describe("day readers in insights, daily, analytics, dashboard, targets, MCP, the jobs and the Coach apply the rule", () => {
  const scoped = files.filter((rel) =>
    /^lib\/(?:insights|daily|analytics|dashboard|targets|mcp|jobs|ai\/coach)\//.test(
      rel,
    ),
  );
  const readers = scoped.filter((rel) => {
    RAW_READ.lastIndex = 0;
    return RAW_READ.test(code.get(rel)!);
  });

  it("walks the folders and finds their readers", () => {
    expect(scoped.length).toBeGreaterThanOrEqual(250);
    expect(readers.length).toBeGreaterThanOrEqual(30);
  });

  it("every reader applies the rule or is listed with its reason", () => {
    const without = readers.filter((rel) => !RULE.test(code.get(rel)!));
    expect(without.sort()).toEqual(Object.keys(READERS_WITHOUT_RULE).sort());
  });

  it("lists a latest-reading lookup only for types no ladder ranks", () => {
    for (const [file, entry] of Object.entries(READERS_WITHOUT_RULE)) {
      if (entry.reason !== "latest-reading") continue;
      expect(entry.types?.length ?? 0, file).toBeGreaterThan(0);
      for (const type of entry.types ?? []) {
        expect(RANKED_TYPES as readonly string[], file).not.toContain(type);
      }
    }
  });

  it("gives every listed reader a reason", () => {
    for (const [file, { why }] of Object.entries({
      ...READERS_WITHOUT_RULE,
      ...POOLED_DAY_AGGREGATES,
    })) {
      expect(why.length, file).toBeGreaterThan(30);
    }
  });

  it("the matchers catch a planted reader that averages across sources", () => {
    const planted = stripComments(
      `// loadUserSourcePriority is mentioned only in a comment
      const agg = await prisma.measurement
        .aggregate({ where: { userId, type: "HEART_RATE_VARIABILITY" }, _avg: { value: true } });
      const rows = await prisma.$queryRaw\`SELECT AVG(value) FROM measurements m WHERE m."type" = 'PULSE'\`;`,
      "planted.ts",
    );
    RAW_READ.lastIndex = 0;
    expect([...planted.matchAll(RAW_READ)]).toHaveLength(2);
    expect(RULE.test(planted)).toBe(false);
  });
});

/** Arm 3: shared helper reads without the ladder, by file and count. */
const NEWEST_ROWS_WITHOUT_LADDER: Record<
  string,
  { count: number; reason: Reason; why: string }
> = {
  "lib/insights/recent-readings.ts": {
    count: 1,
    reason: "per-source",
    why: "the recent readings keep their source; each day is narrowed to the ladder's source with the person's day cut before any value is formed",
  },
  "lib/insights/correlation-channel-series.ts": {
    count: 1,
    reason: "per-source",
    why: "the channel rows keep their source; every daily series is built through the ladder pick (`buildCumulativeDailySeries`, the night reconstruction)",
  },
  "lib/insights/mood-aggregates.ts": {
    count: 1,
    reason: "per-source",
    why: "the cross-metric rows keep source and device for the crosstab's per-day pick; the correlations pair the same rows the mood page pairs",
  },
  "lib/insights/mood-status.ts": {
    count: 1,
    reason: "per-source",
    why: "the mood status reads the rows the mood page reads (`mood-aggregates.ts`), source and device kept for the crosstab's per-day pick",
  },
};

const LATEST_EVER_WITHOUT_LADDER: Record<
  string,
  { count: number; reason: Reason; why: string }
> = {
  "lib/insights/measurement-input-stamps.ts": {
    count: 1,
    reason: "probe",
    why: "the newest instant of any source per type, hashed into a status note's input stamp; no value is read",
  },
  "lib/daily/briefing-today-read.ts": {
    count: 1,
    reason: "probe",
    why: "the newest instant of any source per type, so a briefing signal only stands on a reading of today; no value is read",
  },
  "lib/mcp/tools/search.ts": {
    count: 1,
    reason: "probe",
    why: "whether a discoverable signal's type holds any live reading; no value is read",
  },
};

/** Calls of `name` whose argument text lacks `marker`, counted by file. */
function unladderedCalls(name: string, marker: RegExp, definedIn: string) {
  const calls = files.flatMap((rel) =>
    rel === definedIn
      ? []
      : callArgs(code.get(rel)!, name).map((args) => ({ file: rel, args })),
  );
  const without = new Map<string, number>();
  for (const c of calls) {
    if (marker.test(c.args)) continue;
    without.set(c.file, (without.get(c.file) ?? 0) + 1);
  }
  return { calls, without: Object.fromEntries(without) };
}

const counts = (listed: Record<string, { count: number }>) =>
  Object.fromEntries(Object.entries(listed).map(([f, a]) => [f, a.count]));

describe("the shared row helpers pass the ladder per call", () => {
  const newest = unladderedCalls(
    "readNewestRowsPerType",
    /\bladder\b/,
    "lib/measurements/newest-per-type.ts",
  );
  const latest = unladderedCalls(
    "readLatestEver",
    /\bpriorityJson\b/,
    "lib/dashboard/summary-reads.ts",
  );

  it("finds the calls at all", () => {
    expect(newest.calls.length).toBeGreaterThanOrEqual(8);
    expect(latest.calls.length).toBeGreaterThanOrEqual(4);
  });

  it("reads newest rows without the ladder only where it is listed", () => {
    expect(newest.without).toEqual(counts(NEWEST_ROWS_WITHOUT_LADDER));
  });

  it("reads latest-ever without the canonical arm only to probe", () => {
    expect(latest.without).toEqual(counts(LATEST_EVER_WITHOUT_LADDER));
    for (const [file, { reason, why }] of Object.entries(
      LATEST_EVER_WITHOUT_LADDER,
    )) {
      expect(reason, file).toBe("probe");
      expect(why.length, file).toBeGreaterThan(30);
    }
    for (const [file, { why }] of Object.entries(NEWEST_ROWS_WITHOUT_LADDER)) {
      expect(why.length, file).toBeGreaterThan(30);
    }
  });

  it("the matchers catch a planted helper read without the ladder", () => {
    const planted = `const a = await readNewestRowsPerType(userId, types, {
      perTypeCap: 10,
    });
    const b = await readNewestRowsPerType(userId, types, { perTypeCap: 10, ladder });
    const c = await readLatestEver(prisma, userId, types);
    const d = await readLatestEver(prisma, userId, types, null, { types, priorityJson });`;
    const n = callArgs(planted, "readNewestRowsPerType");
    const l = callArgs(planted, "readLatestEver");
    expect(n.map((a) => /\bladder\b/.test(a))).toEqual([false, true]);
    expect(l.map((a) => /\bpriorityJson\b/.test(a))).toEqual([false, true]);
  });
});

/** Arm 4: the argument text of every `measurement.findFirst(` call. */
function findFirstCalls(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(/\.measurement\s*\.\s*findFirst\s*\(/g)) {
    out.push(callArgs(code.slice(m.index), "findFirst")[0] ?? "");
  }
  return out;
}

/** Whether a findFirst's arguments take the newest reading of a ranked type. */
function newestOfRankedType(args: string): boolean {
  const ranked = [...args.matchAll(/\btype:\s*"([A-Z0-9_]+)"/g)].some((t) =>
    (RANKED_TYPES as readonly string[]).includes(t[1]),
  );
  const newest = /\bmeasuredAt:\s*"desc"/.test(args);
  const oneSource = /\bsource:/.test(args);
  return ranked && newest && !oneSource;
}

describe("no latest-reading lookup of a ranked type bypasses the headline", () => {
  const calls = files.flatMap((rel) =>
    findFirstCalls(code.get(rel)!).map((args) => ({ file: rel, args })),
  );

  it("finds the lookups at all", () => {
    expect(calls.length).toBeGreaterThanOrEqual(20);
  });

  it("reads a ranked type's newest value only through readLatestCanonical", () => {
    const offenders = calls
      .filter((c) => newestOfRankedType(c.args))
      .map((c) => c.file);
    expect(offenders).toEqual([]);
  });

  it("the matcher catches a planted newest-of-any-source lookup", () => {
    const planted = `const a = await prisma.measurement.findFirst({
      where: { userId, type: "WEIGHT", deletedAt: null },
      orderBy: { measuredAt: "desc" },
      select: { value: true },
    });
    const b = await tx.measurement.findFirst({
      where: { userId, type: "RESTING_HEART_RATE", source: "COMPUTED" },
      orderBy: { measuredAt: "desc" },
    });
    const c = await prisma.measurement.findFirst({
      where: { userId, type: "VASCULAR_AGE" },
      orderBy: { measuredAt: "desc" },
    });`;
    expect(findFirstCalls(planted).map(newestOfRankedType)).toEqual([
      true,
      false,
      false,
    ]);
  });
});

/** Arm 5: the argument text of every `measurement.aggregate(` call. */
function aggregateCalls(code: string): string[] {
  return [...code.matchAll(/\.measurement\s*\.\s*aggregate\s*\(/g)].map(
    (m) => callArgs(code.slice(m.index), "aggregate")[0] ?? "",
  );
}

/** Whether an aggregate folds values of every source into one figure. */
function foldsEverySource(args: string): boolean {
  return /\b_(?:avg|sum):/.test(args) && !/\bsource:/.test(args);
}

describe("no aggregate averages a value over every source", () => {
  const calls = files.flatMap((rel) =>
    aggregateCalls(code.get(rel)!).map((args) => ({ file: rel, args })),
  );

  it("finds the aggregates at all", () => {
    expect(calls.length).toBeGreaterThanOrEqual(2);
  });

  it("reads a window's mean through a canonical-source reader", () => {
    expect(
      calls.filter((c) => foldsEverySource(c.args)).map((c) => c.file),
    ).toEqual([]);
  });

  it("the matcher catches a planted mean of every source", () => {
    const planted = `const a = await prisma.measurement.aggregate({
      where: { userId, type, deletedAt: null, measuredAt },
      _avg: { value: true },
    });
    const b = await prisma.measurement.aggregate({
      where: { userId, type, source: "COMPUTED" },
      _avg: { value: true },
    });
    const c = await prisma.measurement.aggregate({ where: { userId }, _min: { value: true } });`;
    expect(aggregateCalls(planted).map(foldsEverySource)).toEqual([
      true,
      false,
      false,
    ]);
  });
});
