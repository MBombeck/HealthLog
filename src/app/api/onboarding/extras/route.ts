/**
 * `GET /api/onboarding/extras`: whether the optional parts of a first setup
 * apply and are set up (emergency card, care calendar feed, sharing,
 * imports, doctor report schedule, the iPhone app). Deprecated: the web app
 * no longer reads it since the getting-started checklist is gone, and it is
 * removed in 2.0. It answers as before until then.
 *
 * `requireGuardianAuth()`: the record's owner on their own record, or the
 * guardian of a managed profile, who holds the profile's emergency card, care
 * calendar and report schedule; a delegate on an adult's record is refused.
 * Existence and counts only.
 */
import { apiHandler, requireGuardianAuth } from "@/lib/api-handler";
import { apiSuccess } from "@/lib/api-response";
import { annotate } from "@/lib/logging/context";
import { loadChecklistExtras } from "@/lib/onboarding/checklist-extras-load";

export const dynamic = "force-dynamic";

export const GET = apiHandler(async () => {
  const { user, actor } = await requireGuardianAuth();
  const recordKind = user.id === actor.id ? "self" : "managed";
  annotate({
    action: { name: "onboarding.extras.get" },
    meta: { recordKind },
  });
  return apiSuccess(
    await loadChecklistExtras({ recordId: user.id, recordKind }),
  );
});
