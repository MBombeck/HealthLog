/**
 * Which planned dose an intake row was decided for, carried from the decision
 * to the write.
 *
 * The functions that decide where a dose belongs hand on the slot as a bare
 * `Date`; the line of the plan it came from was lost on the way, and no reader
 * can tell it afterwards once the plan was edited. The table below keeps the
 * line beside that very `Date` object: the engine notes it when it mints an
 * occurrence, the write reads it. Neither JSON nor a comparison sees it, so no
 * decision and no answer depends on it.
 *
 * It fails quietly: a copied `Date` has no line, and the row stays empty.
 * `plan-line-writers.test.ts` and `dose-plan-line.test.ts` hold the writers to
 * it. v1.52 replaces the table with an explicit return value of the deciders.
 *
 * Empty is always allowed, a wrong line never: where two lines share a minute,
 * or the decision did not know, nothing is noted.
 */

interface PlannedDoseNote {
  lineId: string;
  plannedAt: Date;
  zone: string;
}

const notes = new WeakMap<Date, PlannedDoseNote | "outside">();

/** What a write stores about the plan; NULL is "not known". */
export interface PlanFact {
  planLineId: string | null;
  plannedAt: Date | null;
  plannedZone: string | null;
  outsidePlan: true | null;
}

const OUTSIDE: PlanFact = {
  planLineId: null,
  plannedAt: null,
  plannedZone: null,
  outsidePlan: true,
};

/**
 * The line a schedule row is: the id it took over from the row it replaced, or
 * its own. Undefined when the row was read without the column: its own id
 * could then be the wrong one.
 */
export function lineOf(row: {
  id: string;
  lineId?: string | null;
}): string | undefined {
  return row.lineId === undefined ? undefined : (row.lineId ?? row.id);
}

/** Note that `at` was minted by this line, for the dose planned `plannedAt`. */
export function notePlannedDose(
  at: Date,
  lineId: string | undefined,
  zone: string,
  plannedAt: Date = at,
): void {
  if (lineId !== undefined) notes.set(at, { lineId, plannedAt, zone });
}

/** Note that a dose at `at` is one no plan asked for. */
export function noteOutsidePlan(at: Date): void {
  notes.set(at, "outside");
}

/** One row can hold a minute two lines share: it is then neither's. */
export function forgetSharedMinutes(slots: readonly Date[]): void {
  const lineAt = new Map<number, string | null>();
  for (const at of slots) {
    const note = notes.get(at);
    if (!note || note === "outside") continue;
    const seen = lineAt.get(at.getTime());
    lineAt.set(
      at.getTime(),
      seen === undefined || seen === note.lineId ? note.lineId : null,
    );
  }
  for (const at of slots) {
    if (lineAt.get(at.getTime()) === null) notes.delete(at);
  }
}

/** The columns for a row on this slot; none where the line is not known. */
export function planFactOf(slot: Date | null): Partial<PlanFact> {
  const note = slot ? notes.get(slot) : undefined;
  if (!note) return {};
  if (note === "outside") return OUTSIDE;
  return {
    planLineId: note.lineId,
    plannedAt: note.plannedAt,
    plannedZone: note.zone,
    outsidePlan: null,
  };
}

/** The columns for a dose moved onto `slot`: what it knew of the old one goes. */
export function planFactOfMove(slot: Date): PlanFact {
  return {
    planLineId: null,
    plannedAt: null,
    plannedZone: null,
    outsidePlan: null,
    ...planFactOf(slot),
  };
}

/**
 * The columns for a dose written onto `slot`. A released pin (`USER_PIN` on the
 * take's own instant) is an extra dose, whatever the slot said. A take the
 * clock bound is no longer one, also where its line is not known.
 */
export function planFactOfDose(dose: {
  slot: Date;
  takenAt: Date | null;
  attributionSource?: string | null;
}): Partial<PlanFact> {
  const { slot, takenAt, attributionSource } = dose;
  if (
    attributionSource === "USER_PIN" &&
    takenAt !== null &&
    takenAt.getTime() === slot.getTime()
  ) {
    return OUTSIDE;
  }
  return {
    ...(attributionSource && { outsidePlan: null }),
    ...planFactOf(slot),
  };
}
