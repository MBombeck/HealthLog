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
import { SharingAccessDeniedError } from "@/lib/api-errors";
import { prisma } from "@/lib/db";
import { findActiveGrant, grantAllows } from "@/lib/sharing/grant-access";

/** Null when the link still holds, else why it does not. */
export async function guardianMintRefusal(link: {
  userId: string;
  /** Null: an older share link whose creator migration 0586 did not find. */
  createdById: string | null;
}): Promise<string | null> {
  const { userId, createdById } = link;
  if (createdById === userId) return null;
  const readSubject = () =>
    prisma.user.findFirst({
      where: activeAccount({ id: userId }),
      select: { managedProfileAt: true },
    });
  if (createdById === null) {
    // On an ordinary account only the owner makes links. On a managed profile
    // it may be a former guardian's, and nobody can tell: refused.
    const subject = await readSubject();
    return subject?.managedProfileAt === null ? null : "creator_unknown";
  }
  const [subject, carrier, grant] = await Promise.all([
    readSubject(),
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

/**
 * Ask again, right before a write, whether the guardian who sent the request
 * may still act on the profile. For a route that waits on somebody else's
 * server between the check and the write: a handover that lands in that wait
 * has already cleared the profile, and the write would put a guardian's
 * channel or key back. Costs nothing on the caller's own record.
 */
export async function assertStillActing(auth: {
  user: { id: string };
  actor: { id: string };
}): Promise<void> {
  const refusal = await guardianMintRefusal({
    userId: auth.user.id,
    createdById: auth.actor.id,
  });
  if (refusal !== null) throw new SharingAccessDeniedError();
}
