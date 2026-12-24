/**
 * The start page's three reads move together: the dose ring comes from the
 * morning cell, and a taken dose used to refresh the snapshot and the digest
 * beside it while the ring kept the old count until the next poll. The
 * bundles below also have to reach the reads a write changes one step away.
 */
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { refetchIfInvalidated } from "@/lib/queries/refetch-interval";
import {
  cycleDayWriteKeys,
  cycleDependentKeys,
  dailyReadKeys,
  documentDependentKeys,
  encounterDependentKeys,
  illnessDependentKeys,
  invalidateAfterBulkWrite,
  invalidateMedicationReads,
  labDependentKeys,
  measurementDependentKeys,
  medicationDependentKeys,
  moodDependentKeys,
  queryKeys,
  workoutDependentKeys,
} from "@/lib/query-keys";
import { dailyKeys } from "@/lib/query-keys/daily";

const stale = (client: QueryClient, key: readonly unknown[]) =>
  client.getQueryState(key)?.isInvalidated;

describe("the start page's reads", () => {
  it("hold every key of the daily factory and the snapshot", () => {
    expect(dailyReadKeys).toEqual(
      expect.arrayContaining([
        ...Object.values(dailyKeys).map((key) => key()),
        queryKeys.dashboardSnapshot(),
      ]),
    );
  });

  it.each(
    Object.entries({
      measurementDependentKeys,
      moodDependentKeys,
      medicationDependentKeys,
      cycleDependentKeys,
      cycleDayWriteKeys,
      illnessDependentKeys,
      encounterDependentKeys,
      workoutDependentKeys,
      labDependentKeys,
    }),
  )("are all in %s", (_name, bundle) => {
    expect(bundle).toEqual(expect.arrayContaining(dailyReadKeys));
  });

  it("a taken dose marks the morning cell", async () => {
    const client = new QueryClient();
    client.setQueryData(queryKeys.dailyMorning(), { scores: {} });
    await invalidateMedicationReads(client);
    expect(stale(client, queryKeys.dailyMorning())).toBe(true);
    client.clear();
  });
});

describe("reads one step away from the write", () => {
  it("a reading or a lab value reaches the check-ups and their count", () => {
    for (const bundle of [measurementDependentKeys, labDependentKeys]) {
      expect(bundle).toContainEqual(queryKeys.measurementReminders());
      expect(bundle).toContainEqual(queryKeys.navCounts());
    }
  });

  it("a document reaches the records that list it", () => {
    for (const key of [
      queryKeys.encounters(),
      queryKeys.vaccinations(),
      queryKeys.imaging(),
      queryKeys.labResults(),
    ]) {
      expect(documentDependentKeys).toContainEqual(key);
    }
  });

  it("a reading reaches its opened day and the source comparison", async () => {
    const client = new QueryClient();
    const keys = [
      queryKeys.measurementDrilldown("PULSE", "2026-09-15"),
      queryKeys.provenanceDay("PULSE", "2026-09-15"),
    ];
    for (const key of keys) client.setQueryData(key, []);
    await client.invalidateQueries({ queryKey: queryKeys.measurements() });
    for (const key of keys) expect(stale(client, key)).toBe(true);
    client.clear();
  });
});

describe("invalidateAfterBulkWrite", () => {
  it("marks the record's reads and leaves account and settings alone", async () => {
    const client = new QueryClient();
    const record = [
      queryKeys.labResults(),
      queryKeys.workouts(),
      queryKeys.moodEntries(),
      queryKeys.medications(),
    ];
    const kept = [queryKeys.authMe(), queryKeys.fitImportStatus()];
    for (const key of [...record, ...kept]) client.setQueryData(key, []);
    await invalidateAfterBulkWrite(client);
    for (const key of record) expect(stale(client, key)).toBe(true);
    for (const key of kept) expect(stale(client, key)).toBe(false);
    client.clear();
  });
});

describe("refetchIfInvalidated", () => {
  async function fetchesOnMount(invalidate: boolean) {
    const client = new QueryClient();
    client.setQueryData(["cell"], "before");
    if (invalidate) await client.invalidateQueries({ queryKey: ["cell"] });
    const queryFn = vi.fn(async () => "after");
    const observer = new QueryObserver(client, {
      queryKey: ["cell"],
      queryFn,
      staleTime: 60_000,
      refetchOnMount: refetchIfInvalidated,
    });
    observer.subscribe(() => {})();
    client.clear();
    return queryFn.mock.calls.length;
  }

  it("refetches on mount what a write marked while nothing was mounted", async () => {
    expect(await fetchesOnMount(true)).toBe(1);
  });

  it("takes an unmarked cell as it is", async () => {
    expect(await fetchesOnMount(false)).toBe(0);
  });
});
