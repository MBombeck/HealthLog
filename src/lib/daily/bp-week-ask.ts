/**
 * The offer to measure blood pressure for a week (`bp_week_offer`), apart
 * from the policy in `asks.ts`, which ranks it last and holds it to the
 * feature-offer switch and Rest mode.
 *
 * It follows a hypertension notification the person's watch gave them, and
 * says nothing about it: the row reads "Blood pressure / Measure a week". A
 * no holds for {@link BP_WEEK_OFFER_NO_DAYS} days, further notifications
 * included.
 */
import { readLatestBpHomeWeek } from "@/lib/bp-home-week/read";
import { BP_WEEK_OFFER_KEY_PREFIX } from "@/lib/daily/ask-intents";
import { BP_WEEK_OFFER_KIND } from "@/lib/daily/bp-week-ask-row";
import { prisma } from "@/lib/db";
import { probeRollupCoverage } from "@/lib/rollups/measurement-coverage";

/** How long after the notification the offer stands. */
export const BP_WEEK_OFFER_DAYS = 14;
export const BP_WEEK_OFFER_NO_DAYS = 90;

const DAY_MS = 86_400_000;

/**
 * Who the offer is put to: the reader on their own record, in the browser or
 * in an app that names `bp_week_offer` in `X-HealthLog-Hero-Item-Kinds`.
 */
export function offersBpWeekAsk(args: {
  authMethod: "cookie" | "bearer";
  grantId: string | null;
  declared: string | null;
}): boolean {
  if (args.grantId !== null) return false;
  if (args.authMethod === "cookie") return true;
  return (args.declared ?? "")
    .split(",")
    .some((entry) => entry.trim() === BP_WEEK_OFFER_KIND);
}

/**
 * The offer's item key while it stands, else null: a hypertension
 * notification of the last two weeks, no no of the last 90 days, and no week
 * running or begun since.
 */
export async function readBpWeekOffer(
  userId: string,
  now: Date,
): Promise<string | null> {
  // The digest has asked which types the record holds already, and the answer
  // is shared within the request: a record that never held a notification,
  // which is most of them, costs no statement here.
  const held = await probeRollupCoverage(userId);
  if (!held.has("HYPERTENSION_EVENT")) return null;
  const event = await prisma.measurement.findFirst({
    where: {
      userId,
      type: "HYPERTENSION_EVENT",
      deletedAt: null,
      measuredAt: {
        gte: new Date(now.getTime() - BP_WEEK_OFFER_DAYS * DAY_MS),
        lte: now,
      },
    },
    orderBy: [{ measuredAt: "desc" }, { id: "desc" }],
    select: { id: true, measuredAt: true },
  });
  if (!event) return null;
  const [refused, begunSince] = await Promise.all([
    prisma.dismissedPriorityItem.count({
      where: {
        userId,
        itemKey: { startsWith: BP_WEEK_OFFER_KEY_PREFIX },
        dismissedAt: {
          gte: new Date(now.getTime() - BP_WEEK_OFFER_NO_DAYS * DAY_MS),
        },
      },
    }),
    prisma.bpHomeWeek.count({
      where: { userId, createdAt: { gte: event.measuredAt } },
    }),
  ]);
  if (refused > 0 || begunSince > 0) return null;
  // A week begun before the notification still answers it while it runs.
  if ((await readLatestBpHomeWeek(userId, now))?.status === "active") {
    return null;
  }
  return `${BP_WEEK_OFFER_KEY_PREFIX}${event.id}`;
}
