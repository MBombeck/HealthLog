/**
 * The lines of a plan (`medications/scheduling/plan-line.ts`) on their way
 * through a restore.
 *
 * A disaster-recovery file gives every row its own id back, so its line ids
 * stay. A portable file is restored under fresh ids, and a line id kept from
 * the file could be a row of another account on the same instance: each line
 * the medication names, in its schedules or in an archived plan, gets a fresh
 * one. A dose that names a line the medication does not know comes back
 * without it.
 */
import { randomUUID } from "node:crypto";

import type { BackupPayload } from "@/lib/validations/backup";

type BackupMedication = BackupPayload["medications"][number];
type BackupDose = BackupPayload["intakeEvents"][number];

/** The line id in the file to the one restored; null for an unknown line. */
export type RestoredLines = (line: string | null | undefined) => string | null;

const entriesOf = (payload: unknown): { lineId?: unknown }[] =>
  Array.isArray(payload) ? payload.filter((entry) => Boolean(entry)) : [];

export function restoredLinesOf(m: BackupMedication): RestoredLines {
  if (m.id) return (line) => line ?? null;
  const fresh = new Map<string, string>();
  const named = [
    ...m.schedules.map((s) => s.lineId),
    ...m.scheduleRevisions
      .flatMap((r) => entriesOf(r.payload))
      .map((entry) => entry.lineId),
  ];
  for (const line of named) {
    if (typeof line === "string" && !fresh.has(line)) {
      fresh.set(line, randomUUID());
    }
  }
  return (line) => (line ? (fresh.get(line) ?? null) : null);
}

/** An archived plan with its lines under the ids they have now. */
export function payloadWithLines(
  payload: unknown,
  lines: RestoredLines,
): unknown {
  if (!Array.isArray(payload)) return payload;
  return payload.map((entry: unknown) => {
    const line = (entry as { lineId?: unknown } | null)?.lineId;
    if (line === undefined) return entry;
    const { lineId: _file, ...rest } = entry as Record<string, unknown>;
    const lineId = typeof line === "string" ? lines(line) : null;
    return lineId === null ? rest : { ...rest, lineId };
  });
}

/** What a dose knows about its plan; empty in a file written before v1.51. */
export function restoredPlanFact(e: BackupDose, lines: RestoredLines) {
  return {
    planLineId: lines(e.planLineId),
    plannedAt: e.plannedAt ? new Date(e.plannedAt) : null,
    plannedZone: e.plannedZone ?? null,
    outsidePlan: e.outsidePlan ? true : null,
  };
}
