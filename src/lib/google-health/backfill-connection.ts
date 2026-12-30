/**
 * The connection a history import reads, as the `where` of what it saves: its
 * progress and its "done" land on no other. A second Google account connected
 * while a slice runs has its own history to read.
 */
export interface GoogleHealthBackfillConnection {
  userId: string;
  id?: string;
  googleUserId?: string;
}

/** What a slice reads of the connection before it starts. */
export const STORED_BACKFILL = {
  id: true,
  googleUserId: true,
  backfillProgress: true,
  backfillCompletedAt: true,
} as const;

export function backfillConnection(
  userId: string,
  stored: { id: string; googleUserId: string | null } | null,
): GoogleHealthBackfillConnection {
  if (!stored) return { userId };
  // An account id not known yet may be learned while the slice runs.
  return stored.googleUserId
    ? { userId, id: stored.id, googleUserId: stored.googleUserId }
    : { userId, id: stored.id };
}
