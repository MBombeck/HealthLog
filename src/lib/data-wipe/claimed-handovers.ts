/**
 * The handovers a data wipe leaves in place, and what it takes out of them.
 *
 * That a managed profile was taken over, and when, stays with the account like
 * its creation date: a copy from before 1.50.3 does not say that it was
 * written under a guardian, and this is what a restore dates it against
 * (`guardianSetupEndedAt`). Who took part goes.
 */
import type { Prisma } from "@/generated/prisma/client";

/** The entry in `WIPE_KEPT_ROWS` (`wipe-plan.ts`): only an unused link goes. */
export const CLAIMED_HANDOVERS = {
  keep: { usedAt: null },
  reason:
    "that the account began as a managed profile and when its person took it over: account history like its creation date, needed so that a copy from before the takeover cannot bring a guardian's setup back. `stripClaimedHandovers` takes out who took part and what access they were given",
};

/** The stored state without the entries of one guardian. */
function withoutGuardian(
  state: Prisma.JsonValue,
  guardianId: string,
): Prisma.InputJsonValue {
  return JSON.parse(
    JSON.stringify(state, (_key, value: unknown) =>
      Array.isArray(value)
        ? value.filter(
            (entry: { guardianId?: unknown } | null) =>
              entry?.guardianId !== guardianId,
          )
        : value,
    ),
  ) as Prisma.InputJsonValue;
}

export async function stripClaimedHandovers(
  client: object,
  userId: string,
): Promise<void> {
  const tx = client as Prisma.TransactionClient;
  // The account's own takeover: the date stays, and nobody's name or access.
  await tx.managedProfileHandover.updateMany({
    where: { profileId: userId, usedAt: { not: null } },
    data: { createdById: null, proposalsJson: {} },
  });
  // Profiles this account handed over as a guardian: the new owner keeps the
  // decision about the others. Locked, so a decision being saved is not lost.
  const minted = await tx.$queryRaw<{ id: string; state: Prisma.JsonValue }[]>`
    SELECT "id", "proposals_json" AS "state"
    FROM "managed_profile_handovers"
    WHERE "created_by_id" = ${userId} AND "used_at" IS NOT NULL
    FOR UPDATE
  `;
  for (const { id, state } of minted) {
    await tx.managedProfileHandover.update({
      where: { id },
      data: {
        createdById: null,
        proposalsJson: withoutGuardian(state, userId),
      },
    });
  }
}
