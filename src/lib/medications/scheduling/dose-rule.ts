/**
 * What one more record of a dose does to the row that already stands for it.
 *
 * The one rule for a single dose, read by every writer: the web, the app and
 * its bulk sync, Telegram and the ingest hook through the slot write
 * (`slot-upsert.ts`), the file import (`intake-import-converge.ts`) and the
 * delete the phone reports from Apple Health
 * (`delete-intakes-by-external-ids.ts`). It asks two things: does a take hold
 * the row (`holds-take.ts`), and who recorded that take.
 *
 * | On the row                     | Arrives                  | Result |
 * | ------------------------------ | ------------------------ | ------ |
 * | taken in HealthLog             | taken, Apple Health, for this slot | one dose: own time stays, the Health id joins (`attach`) |
 * | taken in HealthLog             | taken, Apple Health, unscheduled | a dose of its own beyond five minutes (`extra-dose.ts`), else the row above |
 * | taken in HealthLog             | skipped, anywhere        | stays taken (`alreadyTaken`) |
 * | taken in Apple Health only     | taken, not Apple Health  | stays with its time, and is HealthLog's from now on (`claim`) |
 * | taken, whoever recorded it     | taken or skipped, not Apple Health | stays (`alreadyTaken`) |
 * | taken in Apple Health only     | taken or skipped, Apple Health | the newer Health record (`apply`): an edit in Health is a new record |
 * | open, missed or skipped        | taken                    | taken (`apply`) |
 * | recorded automatically         | taken or skipped         | the record (`apply`): a person made it |
 * | skipped in HealthLog           | skipped, Apple Health    | stays, no Health id (`keep`) |
 * | taken in HealthLog             | deleted in Apple Health  | stays, only the Health id goes |
 * | taken in Apple Health only     | deleted in Apple Health  | deleted |
 * | skipped in HealthLog over a Health dose | deleted in Apple Health | stays, only the Health id goes |
 *
 * A dose is never lost in doubt: a take whose origin is not on record counts
 * as recorded in HealthLog, and which of two records of one dose arrives first
 * does not decide whether it survives a deletion in Apple Health. The rule is
 * asked under the slot's lock. A write repeated under its key never gets here
 * (`replaced-outcome.ts`), and only the status route lets a skip replace a take
 * its sender demonstrably knows (`update-intake-status.ts`).
 */
import type { IntakeTakenVia } from "@/generated/prisma/client";
import { holdsAnswer, holdsTake } from "./holds-take";

/** The columns of an intake row the rule reads. */
export interface RecordedDose {
  takenAt: Date | null;
  skipped: boolean;
  autoMissed: boolean;
  autoRecorded: boolean;
  takenVia?: string | null;
  externalId?: string | null;
}

export interface IncomingDose {
  /** `echo`: a synced projection of the slot that carries no decision. */
  outcome: "taken" | "skipped" | "echo";
  /** A dose event of Apple Health (the entry carries its id). */
  fromAppleHealth: boolean;
}

/**
 * - `apply`: the incoming outcome becomes the row's.
 * - `attach`: the same dose; only its Apple Health id joins the row.
 * - `claim`: the same dose, recorded here too; only its origin changes.
 * - `alreadyTaken`: a take holds the row; nothing is written.
 * - `keep`: the row says it already, or says more; nothing is written.
 */
export type DoseDecision =
  "apply" | "attach" | "claim" | "alreadyTaken" | "keep";

/**
 * A take a person recorded in HealthLog, or one whose origin is unknown.
 * `takenVia` is `APPLE_HEALTH` only on a take Apple Health recorded: a Health
 * record never restamps a take that was there first, and migration 0726
 * cleared it on the older rows that cannot say.
 */
export function takenInHealthLog(row: RecordedDose): boolean {
  return holdsTake(row) && row.takenVia !== "APPLE_HEALTH";
}

/**
 * The origin a skip leaves on the row it replaces an outcome of. Over a dose
 * with a Health id, the person's own names where it was recorded; one from
 * Apple Health names none. The id stays under the person's, so the same Health
 * record sent again does not bring the dose back.
 */
export function skipOrigin(
  held: RecordedDose,
  skip: { fromAppleHealth: boolean; takenVia: IntakeTakenVia | undefined },
): { takenVia: IntakeTakenVia | null } | undefined {
  if (skip.fromAppleHealth) return { takenVia: null };
  return (held.externalId ?? null) !== null && skip.takenVia !== undefined
    ? { takenVia: skip.takenVia }
    : undefined;
}

/**
 * Whether the outcome on a row with a Health id is the person's own, so it
 * outlives the Health record: a take recorded here, or a skip over one.
 */
export function outlivesHealth(row: RecordedDose): boolean {
  const own = (row.takenVia ?? "APPLE_HEALTH") !== "APPLE_HEALTH";
  return takenInHealthLog(row) || (row.skipped && holdsAnswer(row) && own);
}

export function decideDose(
  held: RecordedDose,
  incoming: IncomingDose,
): DoseDecision {
  if (incoming.outcome === "echo") {
    return held.takenAt !== null || held.skipped ? "keep" : "apply";
  }
  if (!incoming.fromAppleHealth) {
    if (!holdsTake(held)) return "apply";
    return incoming.outcome === "taken" && !takenInHealthLog(held)
      ? "claim"
      : "alreadyTaken";
  }
  if (takenInHealthLog(held)) {
    return incoming.outcome === "taken" ? "attach" : "alreadyTaken";
  }
  const ownSkip =
    held.skipped &&
    !held.autoRecorded &&
    ((held.externalId ?? null) === null || outlivesHealth(held));
  return incoming.outcome === "skipped" && ownSkip ? "keep" : "apply";
}
