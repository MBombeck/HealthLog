/**
 * The phone counts per type what the server did not store and names the
 * reason, from the batch results' `reason`. Each reason the write path can
 * emit has to be in `HC_SKIP_REASONS` (the documented contract the phone maps
 * from), and nothing may be listed there that the write path never emits.
 *
 * The emitted set is read from the write path's source: `reason:` literals in
 * the batch, its cycle-detail write, and the sink, the `skipped` lists of the
 * record mapper, the sleep stage skips, the meal and height writes' reasons
 * and the folded-window, same-reading, sync-exclusion, day-total and
 * left-out-part constants.
 */
import { describe, expect, it } from "vitest";
import { readSource } from "@/__tests__/helpers/source-files";
import { HC_SKIP_REASONS } from "@/lib/validations/health-connect-skip-reasons";
import { HEIGHT_SKIP_REASONS } from "@/lib/profile/fill-height";
import { MEAL_SKIP_REASONS } from "@/lib/validations/nutrition-meals";
import { FOLDED_WINDOW_REASON } from "@/lib/measurements/folded-window";
import { LOWER_THAN_STORED_REASON } from "@/lib/measurements/day-total-replaces";
import { UNWRITABLE_REASON } from "@/lib/prisma-errors";
import { SAME_READING_REASON } from "@/lib/measurements/same-reading";
import { SYNC_EXCLUDED_REASON } from "@/lib/sync-exclusions/filter";
import { HC_SESSION_PARTS } from "@/lib/validations/health-connect-workout-detail";
import { INVALID_PART_REASONS } from "@/lib/workouts/omit-invalid-parts";

function all(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map((m) => m[1]!);
}

/** Every string literal on the right of a `reason:` key, ternaries included. */
function reasonLiterals(text: string): string[] {
  return all(text, /\breason:\s*([^,\n}]+)/g).flatMap((rhs) =>
    all(rhs, /"([a-z_]+)"/g),
  );
}

function emittedReasons(): Set<string> {
  const batch = readSource("src/lib/health-connect/batch.ts", "reason:");
  const details = readSource(
    "src/lib/health-connect/batch-details.ts",
    "reason:",
  );
  const sink = readSource("src/lib/import/health-connect/sink.ts", "reason:");
  const dayTotals = readSource(
    "src/lib/import/health-connect/day-total-rows.ts",
    "reason:",
  );
  const records = readSource(
    "src/lib/import/health-connect/records.ts",
    "skipped",
  );
  const stages = readSource(
    "src/lib/import/health-connect/sleep-stage-map.ts",
    "type SleepStageSkip",
  );
  const stageType = /type SleepStageSkip\s*=([^;]+);/.exec(stages)?.[1] ?? "";
  return new Set([
    ...reasonLiterals(batch),
    ...reasonLiterals(details),
    ...reasonLiterals(sink),
    ...reasonLiterals(dayTotals),
    // `combine`'s fallback when a record became no row at all.
    ...all(batch, /\?\?\s*"([a-z_]+)"/g),
    ...all(records, /\[\s*"([a-z_]+)"\s*\]/g),
    ...all(records, /skipped\.push\(\s*"([a-z_]+)"\s*\)/g),
    ...all(stageType, /"([a-z_]+)"/g),
    ...MEAL_SKIP_REASONS,
    ...HEIGHT_SKIP_REASONS,
    FOLDED_WINDOW_REASON,
    SAME_READING_REASON,
    SYNC_EXCLUDED_REASON,
    ...HC_SESSION_PARTS.map((part) => INVALID_PART_REASONS[part]),
    LOWER_THAN_STORED_REASON,
    UNWRITABLE_REASON,
  ]);
}

describe("Health Connect batch skip reasons", () => {
  const emitted = emittedReasons();

  it("finds the write path's reasons at all", () => {
    // An empty or tiny match set means the matchers went blind, not that the
    // write path stopped skipping.
    expect(emitted.size).toBeGreaterThanOrEqual(20);
    for (const known of [
      "same_reading_other_source",
      "type_not_wanted",
      "malformed",
      "stale",
      "out_of_bed",
      "no_value",
    ]) {
      expect(emitted).toContain(known);
    }
  });

  it("documents every reason the write path emits", () => {
    const listed = new Set<string>(HC_SKIP_REASONS);
    expect([...emitted].filter((r) => !listed.has(r)).sort()).toEqual([]);
  });

  it("lists no reason the write path never emits", () => {
    expect(HC_SKIP_REASONS.filter((r) => !emitted.has(r))).toEqual([]);
  });

  it("lists each reason once", () => {
    expect(new Set(HC_SKIP_REASONS).size).toBe(HC_SKIP_REASONS.length);
  });
});
