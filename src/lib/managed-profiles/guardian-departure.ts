/**
 * What a managed profile loses when one of its guardians leaves it: by
 * removal, by stepping away, by deleting their account or erasing its data.
 *
 * One place, called by every one of those paths, so what rested on the
 * guardian's access ends with it: the provider app they lent the profile, and
 * the clinician share links they made for it. A link whose creator is unknown
 * (made before 0586) may be theirs and ends too; the remaining guardians make
 * a new one for the people who should keep it. The feeds, the emergency card
 * link and the Wallet pass are checked against the creator's grant each time
 * they are served (`sharing/guardian-minted.ts`), as a share link is.
 */
import type { Prisma } from "@/generated/prisma/client";
import { auditLog } from "@/lib/auth/audit";
import { releaseUnbackedClientApps } from "@/lib/integrations/oauth-kit/connect-target";

type Transaction = Prisma.TransactionClient;

/**
 * End the open share links on `profileId` that `guardianId` made, and those of
 * unknown origin. Does nothing on an account that is not a managed profile:
 * only its owner makes links there, and an unknown creator is the owner.
 */
export async function endShareLinksOfGuardian(
  tx: Transaction,
  profileId: string,
  guardianId: string,
): Promise<number> {
  const profile = await tx.user.findUnique({
    where: { id: profileId },
    select: { managedProfileAt: true },
  });
  if (!profile?.managedProfileAt) return 0;
  const { count } = await tx.clinicianShareLink.updateMany({
    where: {
      userId: profileId,
      OR: [{ createdById: guardianId }, { createdById: null }],
      revokedAt: null,
    },
    data: { revokedAt: new Date() },
  });
  if (count > 0) {
    await auditLog("share-link.revoke.guardian_left", {
      userId: profileId,
      details: { revoked: count, guardianId },
      client: tx,
    });
  }
  return count;
}

/** Settle the record after `grant` ended, in the transaction that ended it. */
export async function settleEndedGrant(
  tx: Transaction,
  grant: { grantorId: string; granteeId: string; acceptedAt: Date | null },
): Promise<void> {
  await releaseUnbackedClientApps(grant.grantorId, tx);
  // An invitation nobody accepted made no guardian, so nobody left.
  if (grant.acceptedAt === null) return;
  await endShareLinksOfGuardian(tx, grant.grantorId, grant.granteeId);
}
