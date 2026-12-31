/**
 * One person's share of a nightly score pass: the day that ended, and any day
 * of the window whose data moved on without the event-driven refresh having
 * seen it (a write while the queue was down, a day stored before results
 * followed their data).
 */
import type { PrismaClient } from "@/generated/prisma/client";
import type { ScoreOutcome } from "@/lib/insights/score-row";
import { MS_PER_DAY } from "@/lib/time-constants";

import type { DailyResult } from "./inputs";
import { refreshDailyResults } from "./refresh";

export async function scoreForTheNight(
  prisma: PrismaClient,
  userId: string,
  result: DailyResult,
  now: Date,
): Promise<{ outcome: ScoreOutcome }> {
  const { outcomes } = await refreshDailyResults(prisma, userId, {
    now,
    results: [result],
    // Every change since the pass of the night before, and a margin.
    since: new Date(now.getTime() - 1.5 * MS_PER_DAY),
  });
  return {
    outcome:
      outcomes.stored + outcomes.unchanged > 0 ? "stored" : "insufficient",
  };
}
