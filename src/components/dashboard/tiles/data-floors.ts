/**
 * The data floor of the dashboard cards that are not one measurement series
 * (the medication chart, the workouts, the preventive-care and achievement
 * cards), from the server's presence answer and the achievements cell.
 *
 * Pure, so the rule is testable on its own (`no-empty-surface-guard`):
 *  - a failed answer opens its floors: an outage must not read as "no data";
 *  - a record that may not ask opens them as well, for the same reason;
 *  - until both answers are in, the page's empty state waits, so it never
 *    paints above a card about to appear.
 */
import type { AccountAccessLevel } from "@/lib/sharing/account-access-view";

export interface DataFloorInputs {
  /** Whether a signed-in user is known yet. */
  user: boolean;
  presence: {
    /** Whether the record on screen may ask at all (`canReadPresence`). */
    readable: boolean;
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

/**
 * Whether the record on screen may read `GET /api/insights/presence`.
 *
 * The route is a MANAGE-level read over the whole record. Inside a record a
 * read or write grant opened, the server refuses it with
 * `sharing.access.denied`, and that code is the grant-loss signal: the shell
 * takes it to mean the grant ended, leaves the record and reloads. So the
 * dashboard of a delegate below MANAGE must not ask, or opening a shared
 * record throws its visitor back out a second later.
 */
export function canReadPresence(
  active: { level: AccountAccessLevel } | null | undefined,
): boolean {
  return active == null || active.level === "manage";
}

export function resolveDataFloors({
  user,
  presence,
  achievements,
}: DataFloorInputs): { dataFloors: DataFloors; floorsPending: boolean } {
  const failed = !presence.readable || presence.isError;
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
      (presence.readable && presence.isLoading) ||
      achievements.isLoading,
  };
}
