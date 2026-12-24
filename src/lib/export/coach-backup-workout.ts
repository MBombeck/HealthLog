/**
 * The workout a Coach conversation was opened from, across a backup.
 *
 * A conversation keeps the id of the workout it was opened from, so every
 * turn carries that workout's figures. The id alone does not survive a
 * portable restore, where workouts get new ids, so the file names the workout
 * by the session's own key as well (source, start, the source's id for it),
 * and a disaster-recovery file carries the id beside it. The restore resolves
 * the reference against the workouts it has just written for the owner, and
 * nothing else: a conversation never comes back pointing at a workout that is
 * not there or that belongs to another account.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";

export interface CoachConversationWorkoutRef {
  /** Disaster-recovery only. */
  id?: string;
  source: string;
  startedAt: string;
  externalId: string | null;
}

/**
 * The reference of each workout the conversations were opened from, read
 * narrowed to the owner. A workout that is gone, or was never theirs, has no
 * entry, and its conversation is written with `workout: null`.
 */
export async function workoutRefsFor(
  prisma: Pick<PrismaClient, "workout">,
  userId: string,
  workoutIds: readonly (string | null)[],
  disasterRecovery: boolean,
): Promise<Map<string, CoachConversationWorkoutRef>> {
  const ids = [...new Set(workoutIds.filter((id): id is string => !!id))];
  if (ids.length === 0) return new Map();
  const workouts = await prisma.workout.findMany({
    where: { userId, id: { in: ids } },
    orderBy: [{ startedAt: "asc" }, { id: "asc" }],
    select: { id: true, source: true, startedAt: true, externalId: true },
  });
  return new Map(
    workouts.map((workout) => [
      workout.id,
      {
        ...(disasterRecovery ? { id: workout.id } : {}),
        source: workout.source,
        startedAt: workout.startedAt.toISOString(),
        externalId: workout.externalId,
      },
    ]),
  );
}

/**
 * The id the restored account gives the workout a conversation was opened
 * from, or null. Resolved only against the owner's own workouts, which the
 * workouts step has already written: by id where the file carries one and
 * the workout kept it, otherwise by the session's key, and only when exactly
 * one workout carries that key.
 */
export async function resolveRestoredWorkoutId(
  tx: Prisma.TransactionClient,
  ownerId: string,
  ref: CoachConversationWorkoutRef | null | undefined,
): Promise<string | null> {
  if (!ref) return null;
  if (ref.id) {
    const kept = await tx.workout.findFirst({
      where: { id: ref.id, userId: ownerId },
      select: { id: true },
    });
    if (kept) return kept.id;
  }
  const matches = await tx.workout.findMany({
    where: {
      userId: ownerId,
      source: ref.source as never,
      startedAt: new Date(ref.startedAt),
      ...(ref.externalId == null ? {} : { externalId: ref.externalId }),
    },
    select: { id: true },
    take: 2,
  });
  return matches.length === 1 ? matches[0].id : null;
}
