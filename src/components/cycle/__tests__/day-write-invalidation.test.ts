/**
 * A save on the cycle page refetches what a day can change and nothing else.
 *
 * Every day write used to evict the whole `["cycle"]` prefix, so each save
 * refetched six reads while the sheet closed: the calendar, the history, the
 * insights and the day log, which the write changes, and the profile and the
 * custom-symptom list, which it cannot. Each answer repainted the page once
 * more. The budget below is the page's reads a day write changes; a new read
 * under the prefix has to be placed on one side or the other.
 */
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import {
  cycleDayWriteKeys,
  cycleDependentKeys,
  invalidateKeys,
  queryKeys,
} from "@/lib/query-keys";

/** Every read the /cycle page holds while the log sheet is open. */
const PAGE_READS = {
  calendar: queryKeys.cycleCalendar("2026-08-30", "2027-05-27"),
  monthCalendar: queryKeys.cycleCalendar("2026-07-01", "2026-07-31"),
  history: queryKeys.cycleHistory(24),
  insights: queryKeys.cycleInsights("de"),
  dayLog: queryKeys.cycleDayLog("2026-11-11"),
  profile: queryKeys.cycleProfile(),
  customSymptoms: queryKeys.cycleCustomSymptoms(),
} as const;

/** The reads a day write leaves alone: no day-log or period route writes them. */
const UNTOUCHED = ["profile", "customSymptoms"] as const;

/** Mounts every page read as an active observer and counts the refetches. */
async function refetchedBy(keys: readonly (readonly unknown[])[]) {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  const fetched: string[] = [];
  const observers = Object.entries(PAGE_READS).map(([name, queryKey]) => {
    client.setQueryData(queryKey, { seeded: true });
    const observer = new QueryObserver(client, {
      queryKey,
      queryFn: async () => {
        fetched.push(name);
        return { seeded: false };
      },
    });
    return observer.subscribe(() => undefined);
  });
  await invalidateKeys(client, keys);
  for (const unsubscribe of observers) unsubscribe();
  client.clear();
  return fetched.sort();
}

describe("a cycle day write refetches what a day can change", () => {
  it("refetches the calendar windows, history, insights and day log only", async () => {
    const fetched = await refetchedBy(cycleDayWriteKeys);
    expect(fetched).toEqual(
      ["calendar", "dayLog", "history", "insights", "monthCalendar"].sort(),
    );
    for (const name of UNTOUCHED) expect(fetched).not.toContain(name);
  });

  it("a settings write still refetches every cycle read", async () => {
    // The guard above must be able to fail: the broad bundle reaches the two
    // reads the narrow one leaves out.
    const fetched = await refetchedBy(cycleDependentKeys);
    for (const name of UNTOUCHED) expect(fetched).toContain(name);
  });
});
