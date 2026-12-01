/**
 * Cut a user's sleep stage rows into sessions, the one cut every sleep
 * reader shares (`analytics/sleep-night.ts`).
 *
 * A session a source marked (`session-mark.ts`) is that source's record and
 * nothing else: two records are never merged, however close, and a record
 * the source scored as a nap stays a nap. Every unmarked row joins the marked
 * session it overlaps most, or failing that the nearest one within
 * `SESSION_GAP_MS`, so another writer's copy of the same sleep (an app's
 * write-back to Apple Health, a watch's stages) stays beside the record it
 * describes and the writer pick decides between them. The unmarked rows near
 * no marked session are clustered by proximity: a new session starts when a
 * row STARTS more than `SESSION_GAP_MS` after the latest END so far, so one
 * long stage block does not split a night and two writers' interleaved rows
 * stay together. Gaps are absolute time, so the cut is DST-immune.
 */
import type { MeasurementSource, SleepStage } from "@/generated/prisma/client";
import { sleepSessionMarkOf } from "./session-mark";

/**
 * Gap (ms) between unmarked stage rows that starts a new sleep session.
 * Stage segments within one night are contiguous (minutes to a couple of
 * hours apart); a > 3 h gap separates a nap from the overnight block, or two
 * genuine sessions in one day. The sleep list pages its nights in SQL with
 * the same cut, so this is the one value both read.
 */
export const SESSION_GAP_MS = 3 * 60 * 60 * 1000;

/** The part of a stage row the cut reads. */
export interface ClusterRow {
  value: number;
  measuredAt: Date;
  sleepStage: SleepStage | null;
  source?: MeasurementSource | null;
  externalId?: string | null;
}

export interface RowSession<R> {
  rows: R[];
  /** A source marked the session as a nap. */
  markedNap: boolean;
}

const startOf = (r: ClusterRow): number =>
  r.measuredAt.getTime() - (Number.isFinite(r.value) ? r.value : 0) * 60_000;

export function clusterSleepSessions<R extends ClusterRow>(
  rows: readonly R[],
): RowSession<R>[] {
  const marked = new Map<
    string,
    { rows: R[]; markedNap: boolean; start: number; end: number }
  >();
  const unmarked: R[] = [];
  for (const r of rows) {
    const mark = sleepSessionMarkOf(r.source, r.externalId);
    if (!mark) {
      unmarked.push(r);
      continue;
    }
    const s = marked.get(mark.key);
    const start = startOf(r);
    const end = r.measuredAt.getTime();
    if (s) {
      s.rows.push(r);
      s.markedNap ||= mark.nap;
      if (start < s.start) s.start = start;
      if (end > s.end) s.end = end;
    } else {
      marked.set(mark.key, { rows: [r], markedNap: mark.nap, start, end });
    }
  }

  const leftovers: R[] = [];
  const sessions = [...marked.values()];
  for (const r of unmarked) {
    const start = startOf(r);
    const end = r.measuredAt.getTime();
    let best: (typeof sessions)[number] | null = null;
    let bestOverlap = 0;
    let bestGap = Number.POSITIVE_INFINITY;
    for (const s of sessions) {
      const overlap = Math.min(end, s.end) - Math.max(start, s.start);
      if (overlap > 0) {
        if (overlap > bestOverlap) {
          best = s;
          bestOverlap = overlap;
        }
      } else if (bestOverlap === 0 && -overlap <= SESSION_GAP_MS) {
        if (-overlap < bestGap) {
          best = s;
          bestGap = -overlap;
        }
      }
    }
    if (best) best.rows.push(r);
    else leftovers.push(r);
  }

  const out: RowSession<R>[] = sessions.map((s) => ({
    rows: s.rows,
    markedNap: s.markedNap,
  }));
  const sorted = [...leftovers].sort((a, b) => startOf(a) - startOf(b));
  let current: R[] = [];
  let sessionEnd = Number.NEGATIVE_INFINITY;
  for (const r of sorted) {
    if (current.length > 0 && startOf(r) - sessionEnd > SESSION_GAP_MS) {
      out.push({ rows: current, markedNap: false });
      current = [];
      sessionEnd = Number.NEGATIVE_INFINITY;
    }
    current.push(r);
    if (r.measuredAt.getTime() > sessionEnd)
      sessionEnd = r.measuredAt.getTime();
  }
  if (current.length > 0) out.push({ rows: current, markedNap: false });
  return out;
}
