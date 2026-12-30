/**
 * GET the officially recommended check-ups that apply to the record: the
 * official rule and its source, never a statement about the person.
 *
 * The answer follows from the birth date, the sex, the smoking answers and
 * the vaccination log, so a grant that opens the reminders but not the health
 * background gets an empty answer.
 */
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { apiSuccess } from "@/lib/api-response";
import { readCheckupRecommendations } from "@/lib/checkups/recommendations-read";
import type { CheckupRecommendations } from "@/lib/checkups/recommendations";
import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import { actingDomainVisibility } from "@/lib/sharing/acting-domains";

export const dynamic = "force-dynamic";

const NOTHING: CheckupRecommendations = {
  country: "off",
  missing: [],
  items: [],
  hidden: [],
};

export const GET = apiHandler(async () => {
  const { user, grantId } = await requireRecordAuth("read", "measurements");
  const domainVisible = await actingDomainVisibility(prisma, grantId);
  const answer = domainVisible("profile")
    ? await readCheckupRecommendations(user.id)
    : NOTHING;
  annotate({
    action: { name: "measurement-reminders.recommendations.list" },
    meta: { country: answer.country, total: answer.items.length },
  });
  return apiSuccess(answer);
});
