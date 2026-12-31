/**
 * The queue that keeps the stored daily results true to their data
 * (`daily-results.ts`), and the send every write makes to it.
 *
 * A person's writes share one job: it waits {@link DAILY_RESULTS_DELAY_SECONDS}
 * so that a sync or an import that writes in many pieces is answered by one
 * pass, and the pass reads the live rows when it starts. While that job waits,
 * further writes find it queued and send nothing. An import of years costs a
 * pass every few minutes for as long as it runs, never one per page.
 */
import { touchesDailyResults } from "@/lib/insights/daily-results/inputs";
import { enqueueWhenBossReady } from "@/lib/jobs/boss-ready";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

export const DAILY_RESULTS_QUEUE = "daily-results-refresh";
export const DAILY_RESULTS_DELAY_SECONDS = 300;

export interface DailyResultsPayload {
  userId: string;
  /** When the first write of the batch asked, ISO 8601. */
  since: string;
}

/**
 * When this process last queued a job per person. The queue itself drops a
 * second send (`short`, keyed on the person); this spares the statement. A
 * little shorter than the delay, so a write never counts on a job that has
 * already started reading.
 */
const queuedUntil = new Map<string, number>();
const SPARE_MS = (DAILY_RESULTS_DELAY_SECONDS - 10) * 1000;

/**
 * A write changed readings (`types`, or unknown when left out), workouts or
 * mood entries of this person. Returns at once and never fails the write.
 */
export function noteDailyResultInputs(
  userId: string,
  types?: Iterable<string>,
): void {
  if (types && !touchesDailyResults(types)) return;
  const now = Date.now();
  if ((queuedUntil.get(userId) ?? 0) > now) return;
  for (const [id, until] of queuedUntil) {
    if (until <= now) queuedUntil.delete(id);
  }
  queuedUntil.set(userId, now + SPARE_MS);
  fireAndForget(
    async () => {
      try {
        const sent = await sendDailyResultsRefresh({
          userId,
          since: new Date(now).toISOString(),
        });
        if (sent === "skipped") queuedUntil.delete(userId);
      } catch (error) {
        queuedUntil.delete(userId);
        throw error;
      }
    },
    { action: "insights.daily_results.enqueue" },
  );
}

/**
 * Queue one person's refresh; a job already waiting for them answers it. The
 * queue then drops this one, and the person's marker goes with it: the waiting
 * job may start any moment, and the next write needs a job of its own.
 */
export function sendDailyResultsRefresh(
  payload: DailyResultsPayload,
  startAfter: number = DAILY_RESULTS_DELAY_SECONDS,
) {
  return enqueueWhenBossReady(DAILY_RESULTS_QUEUE, async (boss) => {
    const id = await boss.send(DAILY_RESULTS_QUEUE, payload, {
      singletonKey: payload.userId,
      startAfter,
      retryLimit: 3,
      retryDelay: 60,
      retryBackoff: true,
    });
    if (id === null) queuedUntil.delete(payload.userId);
  });
}
