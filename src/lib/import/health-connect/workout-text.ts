/**
 * A Health Connect workout's own title and note: the caps both the sync and
 * the export import cut them to, and the update of a stored session whose
 * text the app changed.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { encryptNote, readNote } from "@/lib/crypto/note-cipher";
import { isStableExternalId } from "@/lib/validations/external-id";

import type { PendingWorkout } from "./sink";

/** A workout's title and note caps, the sync's and the backup's. */
export const WORKOUT_TITLE_MAX = 400;
export const WORKOUT_NOTES_MAX = 4000;

/**
 * Free text cut to `max` UTF-16 units, the way the schemas count it, never
 * through a surrogate pair. `undefined` and `null` pass through.
 */
export function clipText<T extends string | null | undefined>(
  text: T,
  max: number,
): T {
  if (typeof text !== "string" || text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return (last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut) as T;
}

/**
 * Stored sessions whose title or note the app changed: the text is
 * rewritten, and the session answers `updated`. A session the app sent
 * without text (`undefined`, an app before `record-detail`) keeps what is
 * stored. Answers the external ids it rewrote.
 */
export async function updateWorkoutText(
  prisma: PrismaClient,
  userId: string,
  sessions: readonly PendingWorkout[],
): Promise<Set<string>> {
  const out = new Set<string>();
  // Only a stable identity names a stored session; the writers mint none
  // other, and the floor keeps it that way.
  const sent = sessions.filter(
    (s) =>
      (s.title !== undefined || s.notes !== undefined) &&
      isStableExternalId(s.externalId),
  );
  if (sent.length === 0) return out;
  const stored = await prisma.workout.findMany({
    where: {
      userId: userId,
      source: "HEALTH_CONNECT",
      externalId: { in: sent.map((s) => s.externalId) },
    },
    select: {
      id: true,
      externalId: true,
      titleEncrypted: true,
      notesEncrypted: true,
    },
  });
  const byId = new Map(stored.map((w) => [w.externalId, w]));
  for (const s of sent) {
    const prior = byId.get(s.externalId);
    if (!prior) continue;
    const data: Prisma.WorkoutUpdateInput = {};
    const text = (v: Uint8Array | null) => {
      try {
        return readNote(v, null) || null;
      } catch {
        // An unreadable stored text is left as it is, not overwritten.
        return undefined;
      }
    };
    const title = clipText(s.title, WORKOUT_TITLE_MAX);
    const notes = clipText(s.notes, WORKOUT_NOTES_MAX);
    const storedTitle = text(prior.titleEncrypted);
    const storedNotes = text(prior.notesEncrypted);
    if (
      title !== undefined &&
      storedTitle !== undefined &&
      (title || null) !== storedTitle
    ) {
      data.titleEncrypted = encryptNote(title);
    }
    if (
      notes !== undefined &&
      storedNotes !== undefined &&
      (notes || null) !== storedNotes
    ) {
      data.notesEncrypted = encryptNote(notes);
    }
    if (Object.keys(data).length === 0) continue;
    await prisma.workout.update({ where: { id: prior.id }, data });
    out.add(s.externalId);
  }
  return out;
}
