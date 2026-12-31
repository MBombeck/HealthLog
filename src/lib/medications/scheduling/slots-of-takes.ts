/**
 * Which slot each take answers on a medication with a plan counted from the
 * last dose.
 *
 * Such a plan has a slot at every take, whatever plan the take was for, since
 * the rows do not say. Beside a calendar plan it got one at every tablet of
 * that plan too, the take was placed there, and the slot it was recorded on
 * stayed open: the tablet of 21:00 taken at 22:30 was asked for again.
 *
 * One rule, for every reader of the ledger:
 *
 *   1. a take recorded on a calendar slot answers that slot;
 *   2. any other take answers the slot the rolling plan has because of it,
 *      however it was stored (an extra dose, one pinned to the open slot);
 *   3. a slot that is there for a take answered elsewhere is no dose at all.
 *
 * Pure: no database access.
 */
import type { SlotBand } from "@/lib/medications/scheduling/attribution";
import {
  isOnTimeFor,
  nearestAnchorBand,
  type HistoryIntake,
} from "@/lib/medications/scheduling/dose-history";

export interface PlacedTakes {
  /** The slots that stand, in the order they came in. */
  bands: SlotBand[];
  /** The take each of them holds. */
  placed: Map<SlotBand, HistoryIntake>;
}

/**
 * The calendar slot a take was recorded on. One the person filed as an extra
 * dose is on none; one the clock placed is on it only inside its window, as
 * on a medication with that plan alone.
 */
function calendarSlotOf(
  take: HistoryIntake,
  calendar: SlotBand[],
): SlotBand | null {
  const at = (take.takenAt as Date).getTime();
  if (take.pinned && take.scheduledFor.getTime() === at) return null;
  const band = nearestAnchorBand(take.scheduledFor, calendar);
  if (!band || take.pinned) return band;
  const inWindow =
    isOnTimeFor(band, at) ||
    (at > band.onTimeEnd.getTime() && at <= band.overdueEnd.getTime());
  return inWindow ? band : null;
}

export function placeTakes(input: {
  /** The slots of the plans that go by the calendar. */
  calendar: SlotBand[];
  /** The slots of the plans counted from the last dose. */
  rolling: SlotBand[];
  /** The instants those plans have a slot at because of a take. */
  takeInstants: ReadonlySet<number>;
  intakes: readonly HistoryIntake[];
}): PlacedTakes {
  const { calendar, rolling, takeInstants, intakes } = input;
  const placed: PlacedTakes["placed"] = new Map();
  if (rolling.length === 0) return { bands: calendar, placed };

  const waiting = new Map<number, HistoryIntake[]>();
  for (const take of intakes) {
    if (!take.takenAt) continue;
    const slot = calendarSlotOf(take, calendar);
    if (slot && !placed.has(slot)) {
      placed.set(slot, take);
      continue;
    }
    const at = take.takenAt.getTime();
    waiting.set(at, [...(waiting.get(at) ?? []), take]);
  }
  const standing = rolling.filter((band) => {
    const at = band.at.getTime();
    if (!takeInstants.has(at)) return true;
    const own = waiting.get(at)?.shift();
    if (own) placed.set(band, own);
    return own !== undefined;
  });
  return { bands: [...calendar, ...standing], placed };
}
