/**
 * v1.7.0 — server-computed `nextDueAt`.
 *
 * Stops the iOS client re-implementing the recurrence engine: the
 * server computes the next due instant per medication by asking the
 * canonical engine (`nextOccurrenceAfter`) for each schedule and taking
 * the earliest. Pure / synchronous — the caller fetches `lastIntakeAt`
 * (rolling cadences re-anchor on it) and the user timezone.
 *
 * Returns null when no schedule has an upcoming slot (paused course,
 * one-shot already in the past, `endsOn` crossed, every schedule PRN).
 */
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
  type WorkerMedicationRow,
  type WorkerScheduleRow,
} from "@/lib/medications/scheduling/worker-helpers";
import {
  advanceRollingOccurrence,
  nextOccurrenceAfter,
  type CanonicalSchedule,
  type RecurrenceContext,
} from "@/lib/medications/scheduling/recurrence";
import { DOSE_WINDOW_DEFAULTS } from "@/lib/medications/scheduling/dose-window-defaults";
import {
  ADHOC_RESOLVE_EPSILON_MS,
  anchorResolvesOccurrence,
  RESOLVE_RADIUS_MS,
  type NearestOccurrenceCache,
} from "@/lib/medications/scheduling/slot-resolution";

/**
 * A row that resolves a slot (taken / deliberately skipped /
 * cron-auto-missed), with its anchoring shape preserved.
 *
 * `slotAnchored: false` marks the ad-hoc shape (`scheduledFor ===
 * takenAt`): such a row resolves a slot only on a near-exact anchor
 * match, never across the drift radius. Slot-anchored rows (the write
 * paths snap their `scheduledFor` to the canonical slot instant) keep
 * the drift radius, and within it resolve their nearest occurrence only
 * (`anchorResolvesOccurrence`).
 */
export interface ResolvedSlotMark {
  at: Date;
  slotAnchored: boolean;
  /** Canonical schedule owner when attribution could identify it. */
  scheduleId?: string;
  /** Diagnostic state carried by exact occurrence-aware callers. */
  status?: "taken" | "skipped" | "autoMissed";
}

/**
 * Map a resolved intake row to its `ResolvedSlotMark`. The ad-hoc shape
 * is detectable only for taken rows (`scheduledFor === takenAt` to the
 * millisecond — the documented standalone-insert contract); skips and
 * auto-misses anchor on their slot by construction.
 */
export function toResolvedSlotMark(row: {
  scheduledFor: Date;
  takenAt: Date | null;
}): ResolvedSlotMark {
  return {
    at: row.scheduledFor,
    slotAnchored:
      row.takenAt === null ||
      row.takenAt.getTime() !== row.scheduledFor.getTime(),
  };
}

/**
 * Predicate over the canonical occurrences of ONE schedule: true when a
 * resolved row stands for the occurrence at `slotAt`. Each row resolves
 * its nearest occurrence only, measured across every schedule of the
 * medication, so a sibling slot closer than the drift radius is never
 * swallowed (see `slot-resolution.ts` for the rule). The era floor is
 * enforced by the band range in the overdue search and by `now` in the
 * forward walk, not here.
 */
function buildIsResolved(
  resolved: ResolvedSlotMark[],
  identity: {
    schedule: CanonicalSchedule;
    schedules: CanonicalSchedule[];
    ctx: RecurrenceContext;
  },
): (slotAt: Date) => boolean {
  const cache: NearestOccurrenceCache = new Map();
  return (slotAt: Date): boolean => {
    for (const r of resolved) {
      if (r.scheduleId !== undefined && r.scheduleId !== identity.schedule.id) {
        continue;
      }
      const resolves = anchorResolvesOccurrence({
        anchor: r.at,
        occurrenceAt: slotAt,
        radiusMs: r.slotAnchored ? RESOLVE_RADIUS_MS : ADHOC_RESOLVE_EPSILON_MS,
        schedule: identity.schedule,
        schedules: identity.schedules,
        ctx: identity.ctx,
        cache,
      });
      if (resolves) return true;
    }
    return false;
  };
}

/**
 * v1.16.4 — how far back the open-overdue search mints bands. The widest
 * possible band reach is a weekly slot's on-time half-width plus its
 * overdue tail (1 + 4 days); one spare day absorbs DST / timezone skew.
 * Exported so the list route can widen its resolved-slot read to the
 * same horizon.
 */
export const OVERDUE_LOOKBACK_MS =
  (DOSE_WINDOW_DEFAULTS.weeklyOnTimeDays +
    DOSE_WINDOW_DEFAULTS.weeklyOverdueDays +
    1) *
  24 *
  60 *
  60 *
  1000;

export function computeNextDueAt(input: {
  medication: WorkerMedicationRow;
  schedules: WorkerScheduleRow[];
  now: Date;
  userTz: string;
  lastIntakeAt: Date | null;
  /**
   * v1.15.10 — slot instants the user has already acted on (taken / skipped /
   * auto-missed). The next-due search skips any occurrence that matches one of
   * these so a twice-daily med whose remaining slots today are all logged
   * advances to the next genuinely-open slot (tomorrow's first dose) instead
   * of re-surfacing a resolved present/past slot. Omit for the legacy
   * purely-time-anchored next-due. v1.16.9 — each mark carries its
   * anchoring shape; ad-hoc rows only resolve on a near-exact match.
   */
  resolvedSlots?: ResolvedSlotMark[];
  eraStart?: Date | null;
}): Date | null {
  return computeNextDue(input)?.at ?? null;
}

interface DueCandidate {
  at: Date;
  scheduleId: string;
}

export function computeNextDue(input: {
  medication: WorkerMedicationRow;
  schedules: WorkerScheduleRow[];
  now: Date;
  userTz: string;
  lastIntakeAt: Date | null;
  /** Where one plan is counted from, when each has a count of its own. */
  anchorOf?: (scheduleId: string) => Date | null;
  resolvedSlots?: ResolvedSlotMark[];
  eraStart?: Date | null;
}): DueCandidate | null {
  const { medication, schedules, now, userTz, lastIntakeAt } = input;
  if (schedules.length === 0) return null;

  const canonicals = schedules.map(buildCanonicalSchedule);
  let earliest: DueCandidate | null = null;
  for (const canonical of canonicals) {
    const ctx = buildRecurrenceContext({
      medication,
      userTz,
      lastIntakeAt: input.anchorOf?.(canonical.id) ?? lastIntakeAt,
    });
    const isResolved = buildIsResolved(input.resolvedSlots ?? [], {
      schedule: canonical,
      schedules: canonicals,
      ctx,
    });
    // Walk forward past slots the user has already resolved. Bounded so a
    // fully-logged-ahead history can't spin.
    let after = now;
    let next = nextOccurrenceAfter(canonical, after, ctx);
    for (let step = 0; step < 64; step++) {
      if (next === null) break;
      if (!isResolved(next.at)) {
        if (earliest === null || next.at.getTime() < earliest.at.getTime()) {
          earliest = { at: next.at, scheduleId: canonical.id };
        }
        break;
      }
      if (canonical.rollingIntervalDays !== null) {
        next = advanceRollingOccurrence(canonical, next, ctx);
        continue;
      }
      after = new Date(next.at.getTime());
      next = nextOccurrenceAfter(canonical, after, ctx);
    }
  }
  return earliest;
}
