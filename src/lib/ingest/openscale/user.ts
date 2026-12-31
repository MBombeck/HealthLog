/**
 * One openScale user per address and token.
 *
 * openScale-sync posts every openScale user of the phone to its one webhook
 * address, so a family's scale would land in one record. The address therefore
 * says whose weigh-ins it takes (`?user=1`, openScale's own number, no
 * secret); the others' are left out. The number is also written on every row
 * the token stores, so a token that holds one user's weigh-ins never takes a
 * second one's, even when somebody edits the address later. A new number needs
 * a new token.
 */
import { EXTERNAL_SOURCE } from "@/lib/measurements/external-source";
import { OPENSCALE_ID_PREFIX } from "@/lib/import/openscale-reading";
import { prisma } from "@/lib/db";

const MARK = "openscale-sync user ";

/** What a stored row's `externalSourceVersion` says. */
export const openscaleUserMark = (user: number) => `${MARK}${user}`;

/** The openScale user whose weigh-ins the token stored, or null for none. */
export async function openscaleUserOfToken(
  userId: string,
  tokenId: string,
): Promise<number | null> {
  const row = await prisma.measurement.findFirst({
    where: {
      userId,
      ingestTokenId: tokenId,
      source: EXTERNAL_SOURCE,
      deletedAt: null,
      externalId: { startsWith: OPENSCALE_ID_PREFIX },
      externalSourceVersion: { startsWith: MARK },
    },
    select: { externalSourceVersion: true },
  });
  const user = Number(row?.externalSourceVersion?.slice(MARK.length));
  return row && Number.isInteger(user) ? user : null;
}

/**
 * The openScale users of a message, for the person to find their number:
 * `1 (Anna), 2 (Ben)`. Short, because the app shows 200 characters.
 */
export function listOpenscaleUsers(
  users: ReadonlyMap<number, string | undefined>,
): string {
  const shown = [...users].slice(0, 4).map(([user, name]) => {
    // Printable characters only: the app shows the answer as it comes.
    const label = name?.replace(/[^\p{L}\p{N} ._-]/gu, "").slice(0, 12);
    return label ? `${user} (${label})` : String(user);
  });
  return shown.join(", ") + (users.size > shown.length ? ", …" : "");
}
