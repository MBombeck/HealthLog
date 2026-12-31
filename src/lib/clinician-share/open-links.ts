/**
 * Which of a record's clinician share links still open.
 *
 * A link closes by revocation or expiry, and a guardian's link also with the
 * guardian's access to the profile (`guardianMintRefusal`), the rule the share
 * surface applies on every read.
 */
import { prisma } from "@/lib/db";
import { guardianMintRefusal } from "@/lib/sharing/guardian-minted";

/** The creators whose links open for nobody any more. Asked once per creator. */
export async function refusedLinkCreators(
  userId: string,
  creatorIds: ReadonlyArray<string | null>,
): Promise<Set<string | null>> {
  const answers = await Promise.all(
    [...new Set(creatorIds)].map(async (createdById) => ({
      createdById,
      refusal: await guardianMintRefusal({ userId, createdById }),
    })),
  );
  return new Set(
    answers
      .filter(({ refusal }) => refusal !== null)
      .map(({ createdById }) => createdById),
  );
}

/** Whether the record has a share link that opens right now. */
export async function hasOpenShareLink(userId: string): Promise<boolean> {
  const rows = await prisma.clinicianShareLink.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    distinct: ["createdById"],
    select: { createdById: true },
  });
  const creators = rows.map((row) => row.createdById);
  const refused = await refusedLinkCreators(userId, creators);
  return creators.some((createdById) => !refused.has(createdById));
}
