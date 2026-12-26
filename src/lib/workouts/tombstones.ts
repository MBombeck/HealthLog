/**
 * The memory of a workout the person deleted in HealthLog.
 *
 * A workout row is removed outright when it is deleted; its key
 * `(source, externalId)` stays behind in `workout_tombstones`. Every workout
 * write path runs its rows through {@link withoutDeletedWorkouts} before it
 * stores them, so a sync from any source (a provider poll, the phone's batch,
 * a webhook) drops a deleted workout instead of writing it back.
 * `src/__tests__/workout-tombstone-guard.test.ts` holds every workout insert
 * in `src/lib` to this helper.
 *
 * An Apple Health workout is also remembered by its session
 * (`workoutSessionKey`), because the iPhone app and an Apple Health export
 * store one session under two different ids: deleting either keeps the
 * iPhone's sync of both out. The two may file it under different sports, and
 * a sport may have moved since the deletion, so the lookup asks for every
 * sport the session can carry (`appleHealthSessionSports`).
 * Other sources match by id alone, so a person entering the same session by
 * hand again is never refused.
 *
 * A file the person imports on purpose (an Apple Health or Health Connect
 * export, a FIT file) lifts the tombstones of the workouts it holds and
 * writes them again (`origin: "file-import"`, the shared rule
 * `personDeletionHolds`, which the measurements follow too).
 *
 * Only the person's delete writes a tombstone ({@link rememberDeletedWorkout}).
 * A deletion at the source (the phone's `DELETE /api/workouts/by-external-ids`)
 * removes the row and writes none, so a workout restored there may come back.
 * A workout without an external id needs no memory: nothing re-sends it.
 */
import type { MeasurementSource, Prisma } from "@/generated/prisma/client";
import { prisma as defaultPrisma } from "@/lib/db";
import { workoutSessionKey } from "@/lib/measurements/pick-canonical-workout-rows";
import {
  DELETED_IN_HEALTHLOG_REASON,
  personDeletionHolds,
  type RecordWriteOrigin,
} from "@/lib/sync/tombstone-repost";

import { appleHealthSessionSports, sentSport } from "./iphone-app-sport";

/** The per-entry `reason` of a workout dropped because it was deleted. */
export const WORKOUT_DELETED_IN_HEALTHLOG_REASON = DELETED_IN_HEALTHLOG_REASON;

type TombstoneReader = Pick<typeof defaultPrisma, "workoutTombstone">;
type TombstoneWriter = Pick<Prisma.TransactionClient, "workoutTombstone">;

/** What a write path names for each row it is about to store. */
export interface WorkoutTombstoneKey {
  source: MeasurementSource;
  externalId: string;
  /** The session columns; only an Apple Health row is matched by them. */
  session?: { sportType: string; startedAt: Date; durationSec: number };
}

/** At most this many keys per lookup, so a large import stays one query each. */
const LOOKUP_CHUNK = 1000;

function idKey(source: string, externalId: string): string {
  return `${source}\u0000${externalId}`;
}

/** The session key an Apple Health row is also remembered by, else null. */
export function tombstoneSessionKey(key: WorkoutTombstoneKey): string | null {
  if (key.source !== "APPLE_HEALTH" || !key.session) return null;
  return workoutSessionKey({ source: key.source, ...key.session });
}

/** Every session key a deletion of this Apple Health row may be stored under. */
function sessionKeysFor(key: WorkoutTombstoneKey): string[] {
  const { session } = key;
  if (!session) return [];
  return appleHealthSessionSports(session.sportType).flatMap(
    (sportType) =>
      tombstoneSessionKey({ ...key, session: { ...session, sportType } }) ?? [],
  );
}

/**
 * The rows of a write that were not deleted in HealthLog, and the ones that
 * were. `keyFor` names a row's key; a row it answers `null` for (no external
 * id) always passes. Under `origin: "file-import"` nothing is held back: the
 * tombstones the rows meet are removed and every row is kept.
 */
export async function withoutDeletedWorkouts<T>(
  userId: string,
  rows: readonly T[],
  keyFor: (row: T) => WorkoutTombstoneKey | null,
  client: TombstoneReader = defaultPrisma,
  origin: RecordWriteOrigin = "sync",
): Promise<{ kept: T[]; deleted: T[] }> {
  const keyed = rows.map((row) => {
    const key = keyFor(row);
    return { row, key, sessions: key ? sessionKeysFor(key) : [] };
  });
  const wanted = keyed.filter((k) => k.key !== null);
  if (wanted.length === 0) return { kept: [...rows], deleted: [] };

  if (!personDeletionHolds(origin)) {
    // The person's own file: the deletion is lifted for what it holds.
    for (let at = 0; at < wanted.length; at += LOOKUP_CHUNK) {
      const chunk = wanted.slice(at, at + LOOKUP_CHUNK);
      const sessions = [...new Set(chunk.flatMap((k) => k.sessions))];
      await client.workoutTombstone.deleteMany({
        where: {
          userId,
          OR: [
            ...chunk.map((k) => ({
              source: k.key!.source,
              externalId: k.key!.externalId,
            })),
            ...(sessions.length > 0 ? [{ sessionKey: { in: sessions } }] : []),
          ],
        },
      });
    }
    return { kept: [...rows], deleted: [] };
  }

  const foundIds = new Set<string>();
  const foundSessions = new Set<string>();
  for (let at = 0; at < wanted.length; at += LOOKUP_CHUNK) {
    const chunk = wanted.slice(at, at + LOOKUP_CHUNK);
    const sessions = [...new Set(chunk.flatMap((k) => k.sessions))];
    const hits = await client.workoutTombstone.findMany({
      where: {
        userId,
        OR: [
          {
            source: { in: [...new Set(chunk.map((k) => k.key!.source))] },
            externalId: {
              in: [...new Set(chunk.map((k) => k.key!.externalId))],
            },
          },
          ...(sessions.length > 0 ? [{ sessionKey: { in: sessions } }] : []),
        ],
      },
      select: { source: true, externalId: true, sessionKey: true },
    });
    for (const hit of hits) {
      foundIds.add(idKey(hit.source, hit.externalId));
      if (hit.sessionKey) foundSessions.add(hit.sessionKey);
    }
  }

  const kept: T[] = [];
  const deleted: T[] = [];
  for (const { row, key, sessions } of keyed) {
    const gone =
      key !== null &&
      (foundIds.has(idKey(key.source, key.externalId)) ||
        sessions.some((session) => foundSessions.has(session)));
    if (gone) deleted.push(row);
    else kept.push(row);
  }
  return { kept, deleted };
}

/**
 * Remember a workout the person deleted, inside the delete's transaction.
 * A second delete of the same key keeps the first instant. The session is
 * remembered under the sport the row was sent with, which every spelling of
 * the session can be looked up by. Answers whether a
 * tombstone was written (a workout without an external id gets none).
 */
export async function rememberDeletedWorkout(
  tx: TombstoneWriter,
  userId: string,
  row: {
    source: MeasurementSource;
    externalId: string | null;
    sportType: string;
    startedAt: Date;
    durationSec: number;
    metadata?: unknown;
  },
): Promise<boolean> {
  if (row.externalId === null) return false;
  const sessionKey = tombstoneSessionKey({
    source: row.source,
    externalId: row.externalId,
    session: {
      sportType: sentSport(row),
      startedAt: row.startedAt,
      durationSec: row.durationSec,
    },
  });
  await tx.workoutTombstone.createMany({
    data: [
      { userId, source: row.source, externalId: row.externalId, sessionKey },
    ],
    skipDuplicates: true,
  });
  return true;
}
