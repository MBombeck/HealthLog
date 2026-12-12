/**
 * `GET /api/practitioners/suggestions` — the practices (with their address and
 * phone) and the specialties the record's address book already holds, for the
 * add-doctor form to offer back.
 *
 * Same section and level as the address book itself (`("read", "profile")`).
 * `userId` is narrowed from auth and fed to the Prisma `where`, so the lists
 * come from the record's own rows and never from another account's. The fold
 * is in `src/lib/practitioners/suggestions.ts`.
 */
import { prisma } from "@/lib/db";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import { apiSuccess } from "@/lib/api-response";
import { loadPractitionerSuggestions } from "@/lib/practitioners/suggestions";

export const GET = apiHandler(async () => {
  const { user } = await requireRecordAuth("read", "profile");

  const body = await loadPractitionerSuggestions(prisma, user.id);

  annotate({
    action: {
      name: "practitioner.suggestion.list",
      entity_type: "practitioner",
    },
    meta: {
      practices: body.practices.length,
      specialties: body.specialties.length,
    },
  });

  return apiSuccess(body);
});
