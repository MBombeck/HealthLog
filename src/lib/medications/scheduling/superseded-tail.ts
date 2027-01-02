/**
 * How long a dose left open at a plan change stays open: until the next dose of
 * the plan it went over to can be taken. A weekly dose is late for days; open
 * on Wednesday and changed to daily, it was asked for on Thursday beside
 * Thursday's own, two tablets for one.
 *
 * A dose of the new plan that is missed after hours, as a daily one is, sets
 * the measure too: open for the rest of the day of the change, or as long as
 * that plan would leave it open, whichever is later. Nobody is offered
 * yesterday's tablet longer than under a daily plan that was never changed.
 *
 * Only a dose of fixed days ends it. A plan counted from the last one has its
 * own open dose (`rolling-anchor.ts`).
 */
import { ON_TIME_MINUTES } from "@/lib/medications/dose-state/take-rule";
import type { SlotBand } from "@/lib/medications/scheduling/attribution";
import { getUserTodayBounds } from "@/lib/tz/local-day";
import type { PlannedDose } from "@/lib/medications/scheduling/planned-doses";

const NEAR_MS = ON_TIME_MINUTES * 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

interface Stretch {
  from: Date;
  to: Date;
}

export function endedByNextPlan<B extends SlotBand>(
  bands: readonly B[],
  input: {
    /** The last instant the plan of the bands was in force. */
    planEnd: Date | undefined;
    userTz: string;
    scheduleId: string;
    /** Every stretch of the plan and its doses, oldest first. */
    eras: readonly Stretch[];
    doses: readonly (readonly PlannedDose[])[];
    /** The slots of a plan of `eras[index]` in `range`. */
    slotsIn: (index: number, scheduleId: string, range: Stretch) => SlotBand[];
  },
): B[] {
  const { planEnd, userTz, scheduleId, eras, doses, slotsIn } = input;
  if (!planEnd) return [...bands];
  const { end: endOfDay } = getUserTodayBounds(planEnd, userTz);
  const opensAfter = (band: SlotBand): number => {
    const index = doses.findIndex((era) =>
      era.some((dose) => dose.scheduleId === scheduleId),
    );
    let heirs = (doses[index] ?? []).filter((d) => d.scheduleId === scheduleId);
    for (let i = index + 1; i < eras.length; i++) {
      heirs = heirs.flatMap(({ next }) =>
        next && !next.rolling ? [next] : [],
      );
      const range = {
        from: new Date(Math.max(+eras[i]!.from, +band.at + 1)),
        to: new Date(Math.min(+eras[i]!.to, +band.overdueEnd + NEAR_MS)),
      };
      if (range.from > range.to) continue;
      const opens = [...new Set(heirs.map((heir) => heir.scheduleId))]
        .flatMap((id) => slotsIn(i, id, range))
        .map((slot) => {
          // Of a plan on time days ahead, no sooner than the dose itself is near.
          const near = Math.max(+slot.onTimeStart, +slot.at - NEAR_MS);
          const open = +slot.overdueEnd - +slot.at;
          return open < DAY_MS
            ? Math.min(near, Math.max(+endOfDay, +band.at + open))
            : near;
        });
      if (opens.length > 0) return Math.min(...opens);
    }
    return Infinity;
  };
  return bands.map((band) => {
    if (band.overdueEnd <= planEnd) return band;
    const until = Math.max(opensAfter(band), +planEnd);
    return until < +band.overdueEnd
      ? {
          ...band,
          onTimeEnd: new Date(Math.min(+band.onTimeEnd, until)),
          overdueEnd: new Date(until),
          endedByChange: true,
        }
      : band;
  });
}
