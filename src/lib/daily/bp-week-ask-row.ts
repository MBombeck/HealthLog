/**
 * The row of the blood pressure week offer (`bp_week_offer`), apart from the
 * read behind it (`bp-week-ask.ts`): asks.ts stays free of the database.
 */
import { BP_HOME_WEEK_PATH } from "@/lib/bp-home-week/constants";
import { ASK_INTENT } from "@/lib/daily/ask-intents";
import type { DailyAsk } from "@/lib/daily/asks";

export const BP_WEEK_OFFER_KIND = "bp_week_offer" as const;

export function buildBpWeekAsk(
  t: (key: string) => string,
  itemKey: string,
): DailyAsk {
  return {
    kind: BP_WEEK_OFFER_KIND,
    tier: "due",
    itemKey,
    title: t("daily.ask.bpWeekTitle"),
    body: t("daily.ask.bpWeekMeta"),
    subject: null,
    actions: [
      {
        labelKey: "daily.action.start",
        intent: ASK_INTENT.bpWeekStart,
        href: BP_HOME_WEEK_PATH,
      },
      {
        labelKey: "daily.action.no",
        intent: `${ASK_INTENT.later}:${itemKey}`,
      },
    ],
    learnMore: null,
  };
}
