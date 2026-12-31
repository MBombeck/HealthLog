/**
 * A nightly score pass over everyone with recent data. First each person's
 * newest days, then, while the time lasts, any day of the window whose data
 * moved on without the event-driven refresh having seen it: a write while the
 * queue was down, a restore, a day stored before results followed their data.
 *
 * What the time does not reach stays due and goes on the next night, where the
 * people who are done cost a few reads each. So the first night after an
 * update is no longer than any other, however many accounts a server holds.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import {
  runScoreBatch,
  type ScoreBatchResult,
  type ScoreOutcome,
} from "@/lib/insights/score-row";
import { MS_PER_DAY } from "@/lib/time-constants";

import type { DailyResult } from "./inputs";
import { refreshDailyResults } from "./refresh";

/** The night a sync brought in the morning, and the day that ended. */
const NEWEST_DAYS = 2;

/** The three passes start five minutes apart, and each reads the one before. */
const CATCH_UP_MS = 4 * 60_000;

export interface NightlyScoreResult extends ScoreBatchResult {
  /** People with days left for the next night. */
  postponed: number;
}

export interface NightlyScoreOptions {
  now?: Date;
  cap?: number;
  /** Injectable for tests; the time budget otherwise. */
  shouldStopCatchUp?: () => boolean;
}

export async function scoreTheNight(
  prisma: PrismaClient,
  userIds: string[],
  result: DailyResult,
  now: Date,
  actionName: string,
  shouldStopCatchUp?: () => boolean,
): Promise<NightlyScoreResult> {
  const deadline = Date.now() + CATCH_UP_MS;
  const shouldStop = shouldStopCatchUp ?? (() => Date.now() >= deadline);
  // Every change since the pass of the night before, and a margin.
  const since = new Date(now.getTime() - 1.5 * MS_PER_DAY);
  const newest = async (userId: string): Promise<{ outcome: ScoreOutcome }> => {
    const { outcomes, failed } = await refreshDailyResults(prisma, userId, {
      now,
      since,
      results: [result],
      windowDays: NEWEST_DAYS,
    });
    if (outcomes.stored + outcomes.unchanged + outcomes.kept > 0) {
      return { outcome: "stored" };
    }
    if (failed > 0) throw new Error("no day could be stored");
    return { outcome: "insufficient" };
  };
  const batch = await runScoreBatch(userIds, now, newest, actionName);

  let postponed = 0;
  for (const userId of userIds) {
    if (shouldStop()) {
      postponed += 1;
      continue;
    }
    try {
      const { stopped } = await refreshDailyResults(prisma, userId, {
        now,
        since,
        results: [result],
        shouldStop,
      });
      if (stopped) postponed += 1;
    } catch {
      // The first round counted what went wrong for this person's newest days.
      postponed += 1;
    }
  }
  return { ...batch, postponed };
}
