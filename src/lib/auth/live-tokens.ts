/**
 * `isTokenExpired` as a query: which stored tokens are live. A query that
 * takes a missing date for "no expiry" by itself would count a sign-in token
 * without one as live, which every credential check refuses
 * (`access-list-guard.test.ts` keeps such a condition in this file alone).
 * A query about one kind that must expire just asks for a later date.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { mayLackExpiry } from "@/lib/auth/token-lifetime";
import { isTokenExpired, TOKEN_EXPIRY_SELECT } from "@/lib/auth/token-state";

/** The live tokens a person minted with `scope`. */
export function liveTokenWhere(scope: string, now: Date = new Date()) {
  const later = { expiresAt: { gt: now } };
  return {
    revoked: false,
    permissions: { has: scope },
    ...(mayLackExpiry([scope]) ? { OR: [{ expiresAt: null }, later] } : later),
  } satisfies Prisma.ApiTokenWhereInput;
}

/** How many live tokens of any kind the instance holds. */
export async function countLiveTokens(
  db: Pick<PrismaClient, "apiToken">,
  now: Date,
): Promise<number> {
  const [dated, undated] = await Promise.all([
    db.apiToken.count({ where: { revoked: false, expiresAt: { gt: now } } }),
    db.apiToken.findMany({
      where: { revoked: false, expiresAt: null },
      select: TOKEN_EXPIRY_SELECT,
    }),
  ]);
  return dated + undated.filter((token) => !isTokenExpired(token, now)).length;
}
