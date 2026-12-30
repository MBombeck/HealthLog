/**
 * What a mood entry may say, apart from its schemas, so the entry form and the
 * list read it without zod (`src/lib/validations/mood.ts`).
 */
import { ownValue } from "@/lib/own-key";

/**
 * Provenance of a stored mood entry. `MOODLOG` is a legacy value: the bridge
 * that wrote it was removed in v1.32.33, but rows it created are the user's
 * own history and keep their label, so the list filter and the source badge
 * must keep resolving it. Nothing mints new `MOODLOG` rows.
 */
export const MOOD_SOURCES = [
  "MANUAL",
  "MOODLOG",
  "WEB",
  "TELEGRAM",
  "DAYLIO",
  // A quick answer tapped inside a mood-reminder notification (ntfy action).
  "NOTIFICATION",
  // A State of Mind sample the iPhone app imported from Apple Health, posted
  // with its sample UUID as `externalId`; only these rows can be removed by
  // `DELETE /api/mood-entries/by-external-ids`.
  "APPLE_HEALTH",
] as const;

const MOOD_SCORE_MAP: Record<string, number> = {
  SUPER_GUT: 5,
  GUT: 4,
  OKAY: 3,
  SCHLECHT: 2,
  LAUSIG: 1,
};

export function getScoreForMood(mood: string): number {
  return ownValue(MOOD_SCORE_MAP, mood) ?? 3;
}

/**
 * The five-point mood label mapped onto the level-A pleasantness scale (A1).
 *
 * The quick check-in asks one question and offers five faces, and it stays a
 * full-value capture path: its answer produces a real A1 rather than a
 * degraded one. This is the single place those five numbers exist. A second
 * copy anywhere in the tree — including inside a migration — is a drift
 * waiting to happen, which is why the backfill's SQL is read back and compared
 * against this map by a test rather than trusted to stay in step.
 *
 * The endpoints are 1 and 9, not 0 and 10. "LAUSIG" means as bad as this
 * instrument can express, not as bad as a person can feel; pinning it to 0
 * would make every mapped historical entry look more extreme than every future
 * hand-set one and would leave the true extremes unreachable. 5 is the
 * concept's neutral midpoint and is where "OKAY" belongs.
 */
const MOOD_A1_MAP: Record<string, number> = {
  SUPER_GUT: 9,
  GUT: 7,
  OKAY: 5,
  SCHLECHT: 3,
  LAUSIG: 1,
};

/**
 * A1 for a five-point mood label. An unrecognised label answers the neutral
 * midpoint, matching what `getScoreForMood` answers for the same input.
 */
export function getA1ForMood(mood: string): number {
  return ownValue(MOOD_A1_MAP, mood) ?? 5;
}

/** Read-only view of the A1 map, for the guards that pin the backfill to it. */
export function moodA1Map(): Readonly<Record<string, number>> {
  return MOOD_A1_MAP;
}
