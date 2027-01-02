/**
 * The doses a plan change put on another time.
 *
 * 08:00 moved to 09:00 is still the same dose: taken at eight it is not asked
 * for again at nine, and left open it is due once, at nine. The change records
 * each dose it moves on the archived plan (`plan-handover.ts`), as the slot it
 * had and the one it has since. The plan before no longer expects the first,
 * the plan after expects the second, also when that time had passed already.
 * Recorded, not worked out again from the plans: a change made before doses
 * were moved leaves the history as it was.
 */
export interface MovedSlot {
  from: Date;
  to: Date;
}

/** How a moved dose is stored on a revision's payload entry. */
export interface StoredMovedSlot {
  from: string;
  to: string;
}

interface ArchivedPlans {
  validUntil: Date;
  payload?: unknown;
  supersededByRevisionId?: string | null;
}

/** The moved doses of each plan a revision archived, in the payload's order. */
export function movedSlotsOf(payload: unknown): MovedSlot[][] {
  if (!Array.isArray(payload)) return [];
  return payload.map((entry: { movedSlots?: unknown } | null) =>
    Array.isArray(entry?.movedSlots)
      ? entry.movedSlots.flatMap((slot: Partial<StoredMovedSlot> | null) => {
          const from = new Date(String(slot?.from));
          const to = new Date(String(slot?.to));
          return Number.isNaN(+from) || Number.isNaN(+to) ? [] : [{ from, to }];
        })
      : [],
  );
}

/** The slots a plan change moved a dose onto that lie before the change. */
export function slotsMovedBehind(revision: ArchivedPlans | undefined): Date[] {
  return movedSlotsOf(revision?.payload)
    .flat()
    .flatMap(({ to }) => (to < revision!.validUntil ? [to] : []));
}

/**
 * The latest time a moved dose had before, through every change in a row. Moved
 * to a time long past it is open for as long as it was: 08:00 put on 07:00 at
 * eleven would be over the moment it was saved.
 */
export function latestSlotBefore(
  changes: readonly ArchivedPlans[],
  slot: Date,
): Date {
  let latest = slot;
  let at = slot;
  for (const { payload } of [...changes].reverse()) {
    const moved = movedSlotsOf(payload)
      .flat()
      .find(({ to }) => +to === +at);
    if (!moved) break;
    at = moved.from;
    if (at > latest) latest = at;
  }
  return latest;
}

/** The time a moved dose had at first, before every change that moved it. */
export function firstSlotOf(
  changes: readonly ArchivedPlans[],
  slot: Date,
): Date {
  let at = slot;
  for (const { payload } of [...changes].reverse()) {
    const moved = movedSlotsOf(payload)
      .flat()
      .find(({ to }) => +to === +at);
    if (moved) at = moved.from;
  }
  return at;
}

const MINUTE_MS = 60_000;

/**
 * The slot the dose a client names has now. A phone that was offline, or an
 * old message, still gives the time the dose had before the change.
 */
export function slotSinceMoved(
  revisions: readonly ArchivedPlans[] | null | undefined,
  named: Date,
): Date {
  let slot = named;
  const changes = (revisions ?? [])
    .filter((r) => !r.supersededByRevisionId)
    .sort((a, b) => +a.validUntil - +b.validUntil);
  for (const { payload } of changes) {
    const moved = movedSlotsOf(payload)
      .flat()
      .find(({ from }) => Math.abs(+from - +slot) < MINUTE_MS);
    if (moved) slot = moved.to;
  }
  return slot;
}
