/**
 * The data floor of the dashboard cards that are not one measurement series
 * (the medication chart, the workouts, the preventive-care and achievement
 * cards), from the server's presence answer and the achievements cell.
 *
 * Pure, so the rule is testable on its own (`no-empty-surface-guard`):
 *  - a failed answer opens its floors: an outage must not read as "no data";
 *  - so does a presence answer the record on screen cannot give (a shared
 *    record below MANAGE over the whole record): not asked is not "no data";
 *  - until both answers are in, the page's empty state waits, so it never
 *    paints above a card about to appear.
 */
export interface DataFloorInputs {
  /** Whether a signed-in user is known yet. */
  user: boolean;
  presence: {
    /** The route answers in this record (`presenceAnswersIn`). */
    available: boolean;
    isLoading: boolean;
    isError: boolean;
    data:
      | {
          hasMedication: boolean;
          hasWorkouts: boolean;
          hasPreventiveCare: boolean;
        }
      | undefined;
  };
  achievements: {
    isLoading: boolean;
    isError: boolean;
    unlockedCount: number;
  };
}

export interface DataFloors {
  medications: boolean;
  workouts: boolean;
  preventiveCare: boolean;
  achievements: boolean;
}

export function resolveDataFloors({
  user,
  presence,
  achievements,
}: DataFloorInputs): { dataFloors: DataFloors; floorsPending: boolean } {
  const failed = !presence.available || presence.isError;
  const data = failed ? undefined : presence.data;
  return {
    dataFloors: {
      medications: failed || data?.hasMedication === true,
      workouts: failed || data?.hasWorkouts === true,
      preventiveCare: failed || data?.hasPreventiveCare === true,
      achievements: achievements.isError || achievements.unlockedCount > 0,
    },
    floorsPending:
      !user ||
      (presence.available && presence.isLoading) ||
      achievements.isLoading,
  };
}
