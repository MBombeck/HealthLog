/**
 * The data floor of the dashboard cards that are not one measurement series
 * (the medication chart, the workouts, the preventive-care and achievement
 * cards), from the server's presence answer and the achievements cell.
 *
 * Pure, so the rule is testable on its own (`no-empty-surface-guard`):
 *  - a failed answer opens its floors: an outage must not read as "no data";
 *  - a record that may not ask shows none of the three cards: the route would
 *    refuse it, so there is nothing to show them from;
 *  - until both answers are in, the page's empty state waits, so it never
 *    paints above a card about to appear.
 */
import {
  recordRuleAdmits,
  type RecordRouteRule,
  type RecordViewer,
} from "@/lib/sharing/record-page-surfaces";
import { ENTIRE_RECORD } from "@/lib/sharing/scope";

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
 * The guard `GET /api/insights/presence` resolves the caller with: a read
 * over the whole record. `sharing-surface-guard.test.ts` reads the route and
 * fails when its call stops matching this rule.
 */
export const PRESENCE_RULE: RecordRouteRule = {
  guard: "record",
  level: "read",
  scope: ENTIRE_RECORD,
};

/**
 * Whether the record on screen may read `GET /api/insights/presence`.
 *
 * Asked only where the route admits the viewer: a refusal inside a shared
 * record is `sharing.access.denied`, which the shell takes as the grant-loss
 * signal and answers by leaving the record. Every grant that opens the
 * dashboard (a whole-record grant at any level) is admitted.
 */
export function canReadPresence(viewer: RecordViewer): boolean {
  return recordRuleAdmits(PRESENCE_RULE, viewer);
}

export function resolveDataFloors({
  user,
  presence,
  achievements,
}: DataFloorInputs): { dataFloors: DataFloors; floorsPending: boolean } {
  const failed = presence.readable && presence.isError;
  const data = presence.readable && !failed ? presence.data : undefined;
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
