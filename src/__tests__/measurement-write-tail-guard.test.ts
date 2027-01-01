/**
 * Every place that writes `Measurement` rows either runs the shared
 * post-write tail or says here why it does not.
 *
 * Two readers hang off every measurement write: the rollup buckets the write
 * dirtied, and the cached status assessments of the types it touched. The
 * shared tail (`afterMeasurementMutation`) runs both. Several write paths
 * refreshed the rollups by hand and never re-warmed the assessments (the MCP
 * writes, the Telegram reply, both importers), so a reading logged there kept
 * the day's old assessment until the nightly pass. This guard freezes the set
 * of write sites: a new one fails until it is listed with its tail.
 *
 * A tripwire, not a proof: it cannot tell whether a listed reason is still
 * true, only that the set did not change without someone editing this file.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { walkSourceFiles } from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

/**
 * `prisma.measurement.create(`, `tx.measurement.deleteMany(`, … Whitespace
 * and line breaks between the parts are tolerated so a formatter reflow does
 * not hide a site. A helper that writes its caller's rows counts as a write in
 * the caller too, which has to run the tail over them.
 */
const WRITE_RE =
  /\.\s*measurement\s*\.\s*(?:create|createMany|createManyAndReturn|upsert|update|updateMany|updateManyAndReturn|delete|deleteMany)\s*\(|\b(?:deleteSamples|tombstoneSamples|takeBackReadings)\s*\(/g;

/** Runs `afterMeasurementMutation` on the rows it wrote. */
const TAIL = "runs afterMeasurementMutation";

/**
 * Writes here; the module named runs `afterMeasurementMutation` on the same
 * rows (a service split into stages, whose write and tail are siblings).
 */
const TAIL_VIA_PREFIX = "runs afterMeasurementMutation via ";
const TAIL_VIA = (file: string) => `${TAIL_VIA_PREFIX}${file}`;

/**
 * Runs the provider write step (`integrations/sync-kit/after-write.ts`),
 * which is `afterMeasurementMutation` plus the arrivals and, where asked, the
 * dashboard snapshot.
 */
const PROVIDER_TAIL = "runs afterProviderWrite";

/**
 * A reading the person reported (form, assistant, chat): the shared tail plus
 * what only a reported reading starts, the safety check among it.
 */
const REPORTED_TAIL = TAIL_VIA(
  "lib/measurements/create/after-readings-created.ts",
);

/**
 * Every file with a measurement write, and how it keeps the two readers
 * current. A file listed here must still contain a write (a stale entry
 * fails too).
 */
const WRITE_SITES: Record<string, string> = {
  "lib/import/csv-write.ts": TAIL,
  "lib/labs/fhir-import/write-vitals.ts": TAIL,
  "lib/ingest/openscale/write.ts": TAIL_VIA("lib/ingest/openscale/receive.ts"),
  "lib/import/json/measurements.ts": TAIL_VIA("lib/import/json/run.ts"),
  "app/api/measurements/[id]/route.ts": TAIL,
  "app/api/measurements/bulk-delete/route.ts": TAIL,
  // The ignored date range (`lib/sync-exclusions/service.ts`) deletes through
  // the same walk, and its route runs the tail as well.
  "lib/measurements/delete-matching.ts": TAIL_VIA(
    "app/api/measurements/delete-matching/route.ts",
  ),
  "app/api/measurements/by-external-ids/route.ts": TAIL,
  "app/api/measurements/restore/route.ts": TAIL,
  "lib/measurements/batch-ingest/write-measurements.ts": TAIL_VIA(
    "lib/measurements/batch-ingest/tail.ts",
  ),
  "lib/measurements/create/create-readings.ts": REPORTED_TAIL,
  "lib/mental-health/score-projection.ts": TAIL,
  "lib/insights/score-row.ts": TAIL,
  "lib/mcp/writes.ts": REPORTED_TAIL,
  // Takes a deleted value off its night; the edit that needs the night runs
  // the tail over the row it moves.
  "lib/sleep/pap-night-store.ts": TAIL_VIA(
    "app/api/measurements/[id]/route.ts",
  ),
  "lib/sleep/rating.ts": TAIL_VIA("app/api/sleep/rating/route.ts"),
  "lib/measurements/create-from-telegram.ts": REPORTED_TAIL,
  "lib/whoop/sync-body.ts": PROVIDER_TAIL,
  "lib/whoop/webhook-handler.ts": PROVIDER_TAIL,
  "lib/whoop/sync-sleep.ts": PROVIDER_TAIL,
  // Retiring the rows of Oura sleep periods the person rejected or deleted.
  "lib/oura/sync.ts": PROVIDER_TAIL,
  // Retiring the rows of nights Garmin no longer reports.
  "lib/garmin/sync.ts": PROVIDER_TAIL,
  // Retiring the equivalent-distance rows earlier Oura syncs wrote.
  "lib/oura/retire-distance.ts": PROVIDER_TAIL,
  // Integration syncs: each collects the (type, day) pairs it touched and
  // runs the provider write step over them.
  "lib/google-health/sync-core.ts": PROVIDER_TAIL,
  // Garmin's readings through the day: set-based insert, then the provider
  // write step over the days it reached.
  "lib/garmin/intraday.ts": PROVIDER_TAIL,
  "lib/nightscout/sync.ts": PROVIDER_TAIL,
  "lib/withings/sync.ts": PROVIDER_TAIL,
  // Heart rate: once per window, over the days its pages reached.
  "lib/oura/sync-heart-rate.ts": PROVIDER_TAIL,
  // Activity: the touched days, and the day a moved row left.
  "lib/withings/sync-activity.ts": PROVIDER_TAIL,
  "lib/withings/sync-ecg.ts": PROVIDER_TAIL,
  // The reconcile primitive writes one row inside the caller's transaction;
  // its callers (Polar, Oura, WHOOP, the Apple export import) collect the
  // verdicts' dirty identities and run the tail once per batch.
  "lib/measurements/reconcile-external-measurement.ts":
    "a primitive; every caller runs the tail over the verdicts' dirty identities",
  "lib/measurements/import-apple-health-export-writer.ts":
    "the import worker refolds the import's span and re-warms every imported type",
  "lib/measurements/import-unchanged-rows.ts":
    "the Apple export import's natural-key rescue, inside the import; its worker runs both legs once over the whole import",
  "lib/measurements/origin-completions.ts":
    "fills how a stored reading came about, which no rollup or assessment reads",
  "lib/measurements/batch-ingest/direct-twins.ts":
    "keeps the copy of a reading an integration delivered as a tombstone, which no rollup or assessment reads",
  "lib/measurements/batch-ingest/complete-duplicates.ts":
    "fills the origin and the empty meal context of re-sent samples; no value, instant or type changes, and the batch tail marks the glucose caches stale",
  "lib/measurements/relayed-copies.ts": TAIL_VIA(
    "lib/integrations/sync-kit/after-write.ts",
  ),
  "lib/import/health-connect/sink.ts":
    "the shared Health Connect write path: the export import's worker refolds the import's span and re-warms every imported type, and the live batch runs the tail over the rows it wrote",
  "lib/import/health-connect/sleep-nights.ts":
    "touches deleted rows only, which stay deleted: no figure counts them, and the import's worker refolds its span afterwards",
  "lib/health-connect/batch-deletes.ts":
    "hands every row it deletes to the batch (batch.ts), which runs afterMeasurementMutation over all it wrote or deleted",
  "lib/insights/daily-results/refresh.ts":
    "marks stored scores as due (the stamp alone); the pass that works them out runs the tail",
  "lib/insights/strain-stale.ts":
    "marks stored scores as due (the stamp alone); the pass that works them out runs the tail",
  "lib/health-connect/emptied-days.ts":
    "answers `updated` for the day total it takes back, which the batch (lib/health-connect/batch.ts) hands to afterMeasurementMutation",
  "lib/import/fhir-bundle/own-match.ts":
    "renames the import identity alone, which no rollup or assessment reads; the import's worker refolds what the writer then stores",
  "lib/import/file-import/write-measurements.ts":
    "the record-file import worker refolds the import's span and re-warms every imported type (afterBulkImport)",
  "lib/export/measurements-restore.ts":
    "a restore replaces the whole record: it refolds the whole window and drops every per-user cache",
  // Value-preserving reshapes: the same readings folded into daily or hourly
  // rows. The rollups are refolded; the figures an assessment reads do not
  // change, so re-warming would only re-bill the same text.
  "lib/measurements/consolidate-daily-mean.ts":
    "value-preserving consolidation; refolds the touched days",
  "lib/measurements/drain-per-sample-cumulative.ts":
    "value-preserving consolidation; refolds the touched days",
  "lib/measurements/dense-intraday-hourly-rebuild.ts":
    "value-preserving hourly fold; refolds the touched spans",
  "lib/measurements/dense-intraday-retention.ts":
    "value-preserving retention fold; refolds the touched days",
  "lib/measurements/dense-fold-removal.ts":
    "removes the samples the retention fold has just taken into its hourly means, inside the fold's transaction; the fold refolds the touched days",
  "lib/jobs/sleep-timeline-backfill.ts":
    "one-shot re-stamp of stored sleep rows onto their timeline; refolds the touched days",
  "lib/jobs/removed-record-repair.ts":
    "one-shot restore of imported step rows an old consolidation removed; refolds the touched days",
  "lib/sleep/sweep-stale-segments.ts":
    "tombstones re-scored sleep segments inside a sync; the calling sync refolds the night",
  // Writes that do not change a reading.
  "lib/jobs/note-encryption-backfill.ts":
    "encrypts the note column in place; no value, instant or type changes",
  "lib/jobs/measurement-tombstone-cleanup.ts":
    "hard-deletes rows that were already soft-deleted and read nowhere",
  "lib/jobs/compaction-tombstone-purge.ts":
    "hard-deletes compaction tombstones, rows already soft-deleted and read nowhere",
  "lib/jobs/measurement-fold-repair.ts":
    "corrects the value of a folded stats: mean in place, takes the window's live samples into it, and refolds the DAY rollup of a touched daily mean itself; no instant or type changes",
  // The folds' sample writes (#2224); a call of one counts as a write in the
  // caller too, so each pass stays listed with its own reason.
  "lib/measurements/yield-deleted-reading.ts":
    "moves a reading that is already deleted by a millisecond; no total or chart counts it",
  "lib/measurements/fold-sample-writes.ts":
    "deletes or tombstones the samples a consolidation pass has just folded, inside its transaction; the pass refolds the touched days",
  "lib/measurements/fold-constituents.ts":
    "soft-deletes the samples a fold or the fold repair has just taken into a recomputed stats: mean, which accounts for them from then on",
};

function sourceFiles(): string[] {
  return walkSourceFiles(SRC, { floor: 3000 })
    .filter((p) => !p.startsWith("generated/"))
    .filter((p) => !p.includes("__tests__"))
    .filter((p) => !p.endsWith(".test.ts") && !p.endsWith(".test.tsx"))
    .sort();
}

function writeCounts(): Map<string, number> {
  const out = new Map<string, number>();
  for (const rel of sourceFiles()) {
    const matches = readFileSync(join(SRC, rel), "utf8").match(WRITE_RE);
    if (matches && matches.length > 0) out.set(rel, matches.length);
  }
  return out;
}

describe("measurement write tail", () => {
  const counts = writeCounts();

  it("finds the write sites at all", () => {
    // An empty match set would agree with any allowlist.
    expect(counts.size).toBeGreaterThanOrEqual(30);
  });

  it("lists every file that writes measurements", () => {
    const unlisted = [...counts.keys()].filter((f) => !(f in WRITE_SITES));
    expect(
      unlisted,
      "a new measurement write site: run afterMeasurementMutation on the rows it writes, or list it here with the reason it does not",
    ).toEqual([]);
  });

  it("has no stale entries", () => {
    const stale = Object.keys(WRITE_SITES).filter((f) => !counts.has(f));
    expect(stale).toEqual([]);
  });

  it("the files that claim the shared tail call it", () => {
    const claims = Object.entries(WRITE_SITES).filter(
      ([, reason]) => reason === TAIL || reason.startsWith(TAIL_VIA_PREFIX),
    );
    // Both shapes are in use; a set that lost either would check nothing.
    expect(claims.filter(([, r]) => r === TAIL).length).toBeGreaterThan(5);
    expect(
      claims.filter(([, r]) => r.startsWith(TAIL_VIA_PREFIX)).length,
    ).toBeGreaterThan(0);
    const missing = claims
      .map(([file, reason]) =>
        reason.startsWith(TAIL_VIA_PREFIX)
          ? reason.slice(TAIL_VIA_PREFIX.length)
          : file,
      )
      .filter(
        (file) =>
          !/afterMeasurementMutation\s*\(/.test(
            readFileSync(join(SRC, file), "utf8"),
          ),
      );
    expect(missing).toEqual([]);
  });

  it("every path a person reports a reading through asks the safety check", () => {
    const claimed = Object.entries(WRITE_SITES)
      .filter(([, reason]) => reason === REPORTED_TAIL)
      .map(([file]) => file);
    expect(claimed.length).toBe(3);
    for (const file of claimed) {
      expect(readFileSync(join(SRC, file), "utf8"), file).toMatch(
        /afterReadingsCreated\s*\(/,
      );
    }
    for (const file of [
      "lib/measurements/create/after-readings-created.ts",
      "lib/measurements/batch-ingest/tail.ts",
    ]) {
      expect(readFileSync(join(SRC, file), "utf8"), file).toMatch(
        /runSafetyFloorCheck\s*\(/,
      );
    }
  });

  it("the files that claim the provider write step call it", () => {
    const claimed = Object.entries(WRITE_SITES)
      .filter(([, reason]) => reason === PROVIDER_TAIL)
      .map(([file]) => file);
    expect(claimed.length).toBeGreaterThan(0);
    const missing = claimed.filter(
      (file) =>
        !/afterProviderWrite\s*\(/.test(readFileSync(join(SRC, file), "utf8")),
    );
    expect(missing).toEqual([]);
  });

  // The step wakes the person's iPhone beside the refold. Four Withings and
  // Oura syncs ran only the refold, so the app showed their new night, steps
  // or pulse when it was next opened, not when they arrived.
  it("no provider sync runs the inner tail past the provider step", () => {
    const providers = [
      "garmin",
      "google-health",
      "nightscout",
      "oura",
      "polar",
      "whoop",
      "withings",
    ];
    const files = providers.flatMap((dir) =>
      walkSourceFiles(join(SRC, "lib", dir), { floor: 1 })
        .filter((rel) => !/__tests__|\.test\./.test(rel))
        .map((rel) => join("lib", dir, rel)),
    );
    const using = (call: RegExp) =>
      files.filter((file) => call.test(readFileSync(join(SRC, file), "utf8")));
    expect(using(/afterProviderWrite\s*\(/).length).toBeGreaterThan(8);
    expect(using(/afterMeasurementMutation\s*\(/)).toEqual([]);
  });
});
