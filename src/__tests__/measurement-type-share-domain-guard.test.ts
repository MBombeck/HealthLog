/**
 * The measurement table holds rows of three sections of a record, and a grant
 * over the readings opens only the readings (`MEASUREMENT_TYPE_SHARE_DOMAIN`).
 *
 * Two ways that can come undone, one leg each:
 *
 *   1. A sensitive kind is added and nobody says which section it belongs to.
 *      The report catalogue already has to place every kind in a group, so
 *      its fenced group and the sharing table have to name the same kinds.
 *   2. A route starts to answer from the table for a delegate and forgets the
 *      question. Every route a scoped grant reaches either asks it or stands
 *      in {@link FIXED_KINDS} with the kinds it is limited to.
 *
 * `tests/integration/sharing-measurement-type-domains.test.ts` proves what the
 * routes answer; this file is what makes the next one turn up.
 */
import { existsSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

import { describe, expect, it } from "vitest";

import { PHASE_CROSSTAB_METRIC_TYPES } from "@/lib/cycle/phase-crosstab";
import { KIND_TO_TYPE } from "@/lib/measurements/series/kinds";
import {
  MEASUREMENT_LEAF_GROUP,
  SENSITIVE_GROUP_ID,
} from "@/lib/report-selection/catalogue";
import { MEASUREMENT_TYPE_SHARE_DOMAIN } from "@/lib/sharing/scope";
import { OVERLAY_KIND_SPECS } from "@/lib/sleep/night-overlays";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

/** Asking either of these is asking which kinds the grant hides. */
const ASKS = /\b(actingHiddenMeasurementTypes|resolveDayAccess)\(/;

const READS_THE_TABLE =
  /\.(measurement|measurementRollup|personalRecord)\s*\.\s*(find|count|aggregate|groupBy)|(FROM|JOIN)\s+"?(measurements|measurement_rollups|personal_records)\b/;

/**
 * Routes a scoped grant reaches that never answer about a kind the caller
 * names or the record happens to hold, and why.
 */
const FIXED_KINDS: Record<string, string> = {
  "app/api/activity/calendar/route.ts":
    "steps, exercise minutes, strain and workouts",
  "app/api/custom-metrics/route.ts": "the person's own metrics, another table",
  "app/api/custom-metrics/[id]/route.ts": "as above",
  "app/api/custom-metrics/[id]/entries/route.ts": "as above",
  "app/api/measurements/blood-pressure/time-of-day/route.ts":
    "blood pressure and the pulse taken with it",
  "app/api/measurements/series/route.ts": "KIND_TO_TYPE, checked below",
  "app/api/nutrients/route.ts": "nutrients, another table",
  "app/api/nutrients/catalog/route.ts": "reference data",
  "app/api/nutrients/daily/route.ts": "nutrients, another table",
  "app/api/nutrients/energy-balance/route.ts": "energy and weight",
  "app/api/nutrition/meals/route.ts": "meals, another table",
  "app/api/nutrition/meals/[id]/after/route.ts":
    "glucose and pulse after a meal",
  "app/api/sleep/night/route.ts": "sleep and OVERLAY_KIND_SPECS, checked below",
  "app/api/sleep/rhythm/route.ts": "sleep",
  "app/api/workouts/route.ts": "workouts and the training load",
  "app/api/anamnesis/life-circumstances/route.ts": "whether steps exist",
  "app/api/cycle/calendar/route.ts": "wrist temperature",
  "app/api/cycle/insights/route.ts":
    "wrist temperature and PHASE_CROSSTAB_METRIC_TYPES, checked below",
};

/** Comments out, so a route naming the predicate in prose does not count. */
const code = (rel: string) => stripComments(readSourceText(join(SRC, rel)));

/** The modules `rel` imports by value, as paths under `src/`. */
function importsOf(rel: string): string[] {
  const specs = [
    ...code(rel).matchAll(/import\s+(?!type\b)[^;]*?from\s+"([^"]+)"/g),
  ].map((m) => m[1]);
  return specs.flatMap((spec) => {
    const base = spec.startsWith("@/")
      ? spec.slice(2)
      : spec.startsWith(".")
        ? normalize(join(dirname(rel), spec))
        : null;
    if (base === null || base.startsWith("generated/")) return [];
    return [`${base}.ts`, `${base}/index.ts`].filter((path) =>
      existsSync(join(SRC, path)),
    );
  });
}

/** Routes a grant over some sections reaches, with the sections they name. */
function scopedRoutes(): Array<{ rel: string; domains: Set<string> }> {
  return walkSourceFiles(join(SRC, "app"), {
    extensions: [".ts"],
    floor: 300,
  })
    .filter((path) => path.endsWith("route.ts") && !path.includes("__tests__"))
    .map((path) => `app/${path}`)
    .map((rel) => ({
      rel,
      domains: new Set(
        [
          ...code(rel).matchAll(
            /requireRecordAuth\(\s*"(?:read|write)",\s*"(\w+)"/g,
          ),
        ]
          .map((m) => m[1])
          .filter((domain) => domain !== "record"),
      ),
    }))
    .filter(({ domains }) => domains.size > 0);
}

/**
 * Routes that can answer from the table: every one under `measurements`, and
 * one of another section when it or a module it imports reads the table.
 */
function answeringRoutes(): string[] {
  return scopedRoutes()
    .filter(
      ({ rel, domains }) =>
        domains.has("measurements") ||
        [rel, ...importsOf(rel)].some((path) =>
          READS_THE_TABLE.test(code(path)),
        ),
    )
    .map(({ rel }) => rel);
}

describe("every fenced kind of measurement has a section of its own", () => {
  it("names exactly the kinds the report catalogue fences", () => {
    const fenced = Object.entries(MEASUREMENT_LEAF_GROUP)
      .filter(([, group]) => group === SENSITIVE_GROUP_ID)
      .map(([type]) => type)
      .sort();
    expect(fenced.length).toBeGreaterThan(0);
    expect(Object.keys(MEASUREMENT_TYPE_SHARE_DOMAIN).sort()).toEqual(fenced);
  });

  it("files none of them under the readings", () => {
    expect(Object.values(MEASUREMENT_TYPE_SHARE_DOMAIN)).not.toContain(
      "measurements",
    );
  });
});

describe("every route a scoped grant reaches asks which kinds it opens", () => {
  it("asks, or is limited to kinds that are readings", () => {
    const answering = answeringRoutes();
    // The evidence the scan ran: both arms hold something.
    const asking = answering.filter((rel) => ASKS.test(code(rel)));
    expect(asking.length).toBeGreaterThanOrEqual(12);
    expect(asking).toContain("app/api/measurements/route.ts");
    expect(answering).toContain("app/api/cycle/insights/route.ts");

    expect(answering.filter((rel) => !asking.includes(rel)).sort()).toEqual(
      Object.keys(FIXED_KINDS).sort(),
    );
  });

  it("keeps the fixed lists free of a fenced kind", () => {
    const fixed: string[] = [
      ...Object.values(KIND_TO_TYPE),
      ...PHASE_CROSSTAB_METRIC_TYPES,
      ...Object.values(OVERLAY_KIND_SPECS).flatMap((spec) => spec.types),
    ];
    expect(fixed.length).toBeGreaterThan(20);
    expect(
      fixed.filter((type) => type in MEASUREMENT_TYPE_SHARE_DOMAIN),
    ).toEqual([]);
  });
});
