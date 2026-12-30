/**
 * What a backup written before v1.51 needs on its way in.
 *
 * Two migrations of that release corrected stored values, and a migration
 * runs once: a file written before it brings the old values back afterwards.
 * The rules here are those of 0696 and 0726, applied to the file.
 */
import type { BackupPayload } from "@/lib/validations/backup";

/**
 * Whether the file predates v1.51. Every account section written since names
 * the first day of the week, which is new in that release.
 */
export function isFromBefore1510(payload: {
  accountSettings?: object | null;
}): boolean {
  const settings = payload.accountSettings;
  return !settings || !("weekStart" in settings);
}

/**
 * 0696: a saved list of start-page questions from before the night rating
 * existed reads as "switched off". Append it; an empty list turned every
 * question off and stays.
 */
export function withSleepRatingAsked(layout: unknown): unknown {
  if (typeof layout !== "object" || layout === null) return layout;
  const kinds = (layout as { enabledHeroItemKinds?: unknown })
    .enabledHeroItemKinds;
  if (!Array.isArray(kinds) || kinds.length === 0) return layout;
  if (kinds.includes("sleep_rating")) return layout;
  return { ...layout, enabledHeroItemKinds: [...kinds, "sleep_rating"] };
}

/**
 * 0726: a take that carries an Apple Health dose id counts as Apple Health's
 * own only where nothing else can have written it. Deleting the dose in Apple
 * Health removes such a row, so a doubtful stamp is cleared.
 */
export function restoredTakeOrigin(
  payload: BackupPayload,
  e: BackupPayload["intakeEvents"][number],
): (typeof e)["takenVia"] {
  const stored = e.takenVia ?? null;
  if (!e.externalId || !isFromBefore1510(payload)) return stored;
  const writes = e.syncVersion ?? 0;
  const createdByHealth = e.source === "APPLE_HEALTH" && writes === 0;
  if (stored === null) {
    return createdByHealth && e.takenAt && !e.skipped ? "APPLE_HEALTH" : null;
  }
  if (stored !== "APPLE_HEALTH" || createdByHealth) return stored;
  const filledByHealth =
    e.source === "REMINDER" &&
    writes <= 1 &&
    !e.idempotencyKey &&
    !!e.takenAt &&
    !!e.createdAt &&
    new Date(e.createdAt) <= new Date(e.takenAt);
  return filledByHealth ? stored : null;
}
