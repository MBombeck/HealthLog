/**
 * The answer an add-only delegate gets on a key the record already holds.
 *
 * "View and add" consents to new entries. A route that writes onto a key it
 * may find taken (a second rating of a night, a deleted reading entered
 * again) asks `grantIdAllows(grantId, "manage", domain)` and answers with
 * this when the write would replace a stored entry or bring back a deleted
 * one. The grant itself is alive, so the code is `sharing.not_permitted`:
 * clients stay in the record.
 */
import { apiError } from "@/lib/api-response";
import { auditLog } from "@/lib/auth/audit";
import { annotate } from "@/lib/logging/context";

export async function refuseReplacement(args: {
  /** The refused write, as the audit row names it. */
  action: "sleep.rating.refused" | "measurement.create.refused";
  userId: string;
  ipAddress: string | null;
}): Promise<Response> {
  const reason = "entry_exists";
  annotate({
    action: { name: "sharing.replacement.refused" },
    meta: { reason, write: args.action },
  });
  await auditLog(args.action, {
    userId: args.userId,
    ipAddress: args.ipAddress,
    details: { reason },
  });
  return apiError(
    "Changing or restoring an entry is not part of shared access",
    403,
    { errorCode: "sharing.not_permitted" },
  );
}
