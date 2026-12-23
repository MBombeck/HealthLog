/**
 * Whether a standing link a guardian made for a managed profile still holds.
 *
 * A calendar feed, an emergency card link or a clinician share link is minted
 * under a rule that admits the guardian: by the record's owner, or by the guardian of a
 * managed profile (a live MANAGE grant on a record that carries the
 * managed-profile marker). The link outlives the request that made it, so
 * whatever admitted the guardian is read again every time it is served: the
 * guardian's account, the grant, and the marker. A guardian who loses the
 * grant, or a profile handed over to its own person, ends the link on the
 * next fetch or scan. A link the owner made rests on nothing of this.
 *
 * The cycle feed checks the same thing inline, with its own section check
 * (`cycle/feed/serve.ts`).
 */
import { activeAccount } from "@/lib/account-deletion/active-account";
import { prisma } from "@/lib/db";
import { findActiveGrant, grantAllows } from "@/lib/sharing/grant-access";

/** Null when the link still holds, else why it does not. */
export async function guardianMintRefusal(link: {
  userId: string;
  /** Null: made before the creator was stored (`ClinicianShareLink`). */
  createdById: string | null;
}): Promise<string | null> {
  const { userId, createdById } = link;
  // An unknown creator cannot be checked here. Such a link ends with the
  // handover, or as soon as any guardian of its profile leaves
  // (`managed-profiles/guardian-departure.ts`).
  if (createdById == null || createdById === userId) return null;
  const [subject, carrier, grant] = await Promise.all([
    prisma.user.findFirst({
      where: activeAccount({ id: userId }),
      select: { managedProfileAt: true },
    }),
    prisma.user.findFirst({
      where: activeAccount({ id: createdById }),
      select: { id: true },
    }),
    findActiveGrant({ grantorId: userId, granteeId: createdById }),
  ]);
  if (!subject || subject.managedProfileAt === null) return "not_managed";
  if (!carrier) return "carrier";
  if (!grant || !grantAllows(grant, "manage")) return "grant";
  return null;
}
