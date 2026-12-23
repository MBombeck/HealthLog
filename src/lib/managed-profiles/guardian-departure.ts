/**
 * What a managed profile loses when one of its guardians leaves it: by
 * removal, by stepping away, by deleting their account or erasing its data.
 *
 * One place, called by every one of those paths, so what rested on the
 * guardian's access ends with it: the provider app they lent the profile, and
 * the clinician share links they made for it. Every link a guardian made is
 * also checked against their grant each time it is served
 * (`sharing/guardian-minted.ts`); ending the share links here too puts the
 * reason on the record's own trail and shows them as revoked in its list.
 */
import type { Prisma } from "@/generated/prisma/client";
import { auditLog } from "@/lib/auth/audit";
import { releaseUnbackedClientApps } from "@/lib/integrations/oauth-kit/connect-target";

type Transaction = Prisma.TransactionClient;

/** End the open share links on `profileId` that `guardianId` made. */
export async function endShareLinksOfGuardian(
  tx: Transaction,
  profileId: string,
  guardianId: string,
): Promise<void> {
  const { count } = await tx.clinicianShareLink.updateMany({
    where: { userId: profileId, createdById: guardianId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (count === 0) return;
  await auditLog("share-link.revoke.guardian_left", {
    userId: profileId,
    details: { revoked: count, guardianId },
    client: tx,
  });
}

/** Settle the record after `grant` ended, in the transaction that ended it. */
export async function settleEndedGrant(
  tx: Transaction,
  grant: { grantorId: string; granteeId: string },
): Promise<void> {
  await releaseUnbackedClientApps(grant.grantorId, tx);
  await endShareLinksOfGuardian(tx, grant.grantorId, grant.granteeId);
}
