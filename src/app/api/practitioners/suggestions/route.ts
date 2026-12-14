/**
 * `GET /api/practitioners/suggestions` — the practices (with their address and
 * phone) and the specialties the record's address book already holds, for the
 * add-doctor form to offer back.
 *
 * Same section and level as the address book itself (`("read", "profile")`).
 * `userId` is narrowed from auth and fed to the Prisma `where`. On their own
 * record the caller is also offered the address books they may read through a
 * share (`readableGrants`: live, at least READ, covering `profile`); a
 * delegate inside another record sees that record's list alone. Nothing is
 * copied until the form saves the pick. The fold is in
 * `src/lib/practitioners/suggestions.ts`. A shared record whose rows reached
 * the answer is a read of it: its owner's access trail gets a row and the
 * grant its `lastUsedAt`, as for a switched read; a share that added nothing
 * leaves no trace.
 */
import { prisma } from "@/lib/db";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import { apiSuccess } from "@/lib/api-response";
import { loadPractitionerSuggestions } from "@/lib/practitioners/suggestions";
import { readableGrants, touchGrantUsage } from "@/lib/sharing/grant-access";
import { recordDelegatedAccess } from "@/lib/auth/audit";
import { runDetached } from "@/lib/logging/detached";
import { trackBackgroundTask } from "@/lib/logging/background-tasks";

export const GET = apiHandler(async () => {
  const { user, grantId } = await requireRecordAuth("read", "profile");

  const shared =
    grantId === null ? await readableGrants(user.id, "profile") : [];
  const { body, sharedFrom } = await loadPractitionerSuggestions(
    prisma,
    user.id,
    shared.map((grant) => grant.grantorId),
  );
  // The owner's trail says who read their record, as for a switched read.
  for (const grant of shared) {
    if (!sharedFrom.includes(grant.grantorId)) continue;
    trackBackgroundTask(runDetached(() => touchGrantUsage(grant.grantId)));
    trackBackgroundTask(
      runDetached(() => recordDelegatedAccess(grant.grantorId, user.id)),
    );
  }

  annotate({
    action: {
      name: "practitioner.suggestion.list",
      entity_type: "practitioner",
    },
    meta: {
      practices: body.practices.length,
      specialties: body.specialties.length,
      shared_records: shared.length,
      shared_records_used: sharedFrom.length,
    },
  });

  return apiSuccess(body);
});
