/**
 * What `POST /api/ingest/medication` answers a token that may only record
 * doses: what this call said, the id, the slot and the state of the dose.
 *
 * The row it lands on may have been written before, by the person or by
 * another integration, with a time, a dose and a site of their own. A token
 * that cannot read gets none of them. Every field of the published row stays
 * on the wire: with what the call sent, or null.
 *
 * A wildcard token reads the row everywhere else and gets it here as well.
 */
import type { MedicationIntakeEvent } from "@/generated/prisma/client";
import type { PlanFact } from "@/lib/medications/scheduling/plan-line";

/** The published row: what no default read returns is not on the wire. */
type PublishedRow = Omit<MedicationIntakeEvent, keyof PlanFact>;

/** The call an answer is for. */
export interface IngestCall {
  /** `["*"]`, so it may read what is stored. */
  readsStored: boolean;
  /** When the dose was taken: as sent, else the time of the call. */
  takenAt: Date;
  idempotencyKey: string;
}

export function ingestAnswer(
  row: MedicationIntakeEvent,
  call: IngestCall,
  outcome: {
    /** The row is this call's own take, written now or by its first try. */
    own: boolean;
    alreadyTaken: boolean;
    /** The dose of the plan the take belongs to; null for one on no slot. */
    slot: Date | null;
  },
) {
  const { alreadyTaken, own, slot } = outcome;
  if (call.readsStored) return { ...row, alreadyTaken };
  // The sent time is the time of the dose only while the dose is this call's.
  // For one recorded before, or since skipped or taken back, it would be a
  // wrong time to show, and the right one is not this token's to read.
  const holdsThisTake = own && !row.skipped && row.takenAt !== null;
  return {
    id: row.id,
    userId: row.userId,
    medicationId: row.medicationId,
    scheduledFor: slot ?? call.takenAt,
    takenAt: holdsThisTake ? call.takenAt : null,
    skipped: row.skipped,
    autoMissed: row.autoMissed,
    autoRecorded: row.autoRecorded,
    attributionSource: "AUTO" as const,
    source: "API" as const,
    takenVia: holdsThisTake ? ("INTEGRATION" as const) : null,
    idempotencyKey: call.idempotencyKey,
    createdAt: null,
    updatedAt: null,
    injectionSite: null,
    doseTaken: null,
    inventoryConsumption: null,
    externalId: null,
    syncVersion: null,
    deletedAt: null,
    appleHealthDeletedAt: null,
    alreadyTaken,
  } satisfies Record<keyof PublishedRow | "alreadyTaken", unknown>;
}
