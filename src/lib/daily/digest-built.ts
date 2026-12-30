/**
 * What the digest's loader (`load-digest.ts`) does once the digest is built:
 * notes the morning the sleep question was put, after the switch and the
 * module had their say, so that ignoring it counts like "Later"
 * (`recordSleepAskShown`), and files the build's wide event.
 */
import { recordSleepAskShown, wordTopicalAsks } from "@/lib/daily/asks-load";
import type { DailyDigest } from "@/lib/daily/digest";
import { SLEEP_RATING_ASK_KIND } from "@/lib/daily/sleep-rating-ask";
import { annotate } from "@/lib/logging/context";

export async function afterDigestBuilt(
  digest: DailyDigest,
  { topicalVerb }: { topicalVerb?: boolean },
  args: { userId: string; today: string; sleepAskShownToday: boolean },
): Promise<void> {
  if (topicalVerb) {
    // The usual verb stands when the read fails.
    await wordTopicalAsks(args.userId, digest.asks).catch(() => undefined);
  }
  if (
    !args.sleepAskShownToday &&
    digest.asks.some((ask) => ask.kind === SLEEP_RATING_ASK_KIND)
  ) {
    await recordSleepAskShown(args.userId, args.today);
  }

  annotate({
    action: { name: "daily.digest.build" },
    meta: {
      daily_digest_phase: digest.phase,
      daily_digest_sleep_pending: digest.sleepPending,
      daily_digest_item_count: digest.worthALook.length,
      daily_digest_has_score: digest.score !== null,
      daily_digest_has_checkin: digest.worthALook.some(
        (i) => i.kind === "coach_checkin",
      ),
      daily_digest_has_milestone: digest.worthALook.some(
        (i) => i.kind === "milestone",
      ),
      daily_digest_just_in_kind: digest.justIn?.kind ?? null,
      daily_digest_has_reaction_line: digest.reactionLine !== null,
    },
  });
}
