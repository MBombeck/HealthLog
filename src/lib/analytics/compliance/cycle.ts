// Extracted from the former single-file `compliance.ts`. See `../compliance.ts`
// (the barrel) for the module map. Pure move — no logic changes.

import { isOnTimeOf } from "@/lib/medications/scheduling/plan-of-take";
import {
  anchorPastSkips,
  countsPlansApart,
  isPastCutoff,
  ownRollingAnchor,
  type PlanDose,
  anchorSinceSwitch,
  type RollingSkip,
} from "@/lib/medications/scheduling/rolling-anchor";
import {
  advanceRollingOccurrence,
  nextOccurrenceAfter,
  type CanonicalSchedule,
  type Occurrence,
  type RecurrenceContext,
} from "@/lib/medications/scheduling/recurrence";
import {
  ADHOC_RESOLVE_EPSILON_MS,
  anchorResolvesOccurrence,
  RESOLVE_RADIUS_MS,
  type NearestOccurrenceCache,
} from "@/lib/medications/scheduling/slot-resolution";
import {
  lastNonSkippedTakenAt,
  type ComplianceIntakeInstant,
  type ComplianceMedicationContext,
  type ComplianceSchedule,
} from "./types";
import { toCanonicalSchedule, toRecurrenceCtx } from "./adapters";

/**
 * v1.13.x Fix 4 — the current-cycle descriptor. SEPARATE from the
 * percentage rows: a sparse med (weekly+ injection) whose current cycle is
 * not yet due must NOT render a scary red 0%. The percentage rows reflect
 * only CLOSED cycles (the open forward cycle is `upcoming`, excluded from
 * the denominator); this descriptor carries the open-cycle state so the
 * card can render a neutral "next dose in N days" / "due today" / "overdue"
 * line decoupled from the rate.
 *
 * States:
 *   - `on_track`: `now < nextDueAt`. The next dose simply hasn't come round.
 *   - `due`: `nextDueAt ≤ now ≤ graceUntil`. A neutral / amber call-to-action.
 *   - `missed`: `now > graceUntil` and the cycle has no logged intake. The
 *     only state that should tint red.
 *   - `none`: no schedule projects a next dose (PRN, paused, ended). The
 *     card shows no current-cycle line.
 *
 * `hasClosedCycles` is false for a brand-new sparse med with zero closed
 * dose cycles — the card then surfaces a neutral "no closed dose cycles
 * yet" state instead of a misleading 100% / 0%.
 */
export type CurrentCycleState = "on_track" | "due" | "missed" | "none";

export interface CurrentCycle {
  state: CurrentCycleState;
  /** The open cycle's due instant (ISO via JSON). Null when `state === "none"`. */
  nextDueAt: Date | null;
  /** End of the due slot's grace window. Null when `state === "none"`. */
  graceUntil: Date | null;
  /**
   * Whether the trailing window holds at least one CLOSED dose cycle. When
   * false the percentage rows are vacuous (no closed cycle to score) and the
   * card should show a neutral "not enough data yet" state.
   */
  hasClosedCycles: boolean;
}

/**
 * v1.13.x Fix 4 — classify the medication's open (current) dose cycle.
 *
 * Uses the canonical engine's {@link nextOccurrenceAfter} to find the
 * earliest projected dose at or after the start of the search (one ms before
 * `now` so a slot landing exactly now is captured). The rolling branch of
 * `nextOccurrenceAfter` floors to the start of the user's current day, so an
 * overdue rolling dose still surfaces as the next slot — that lets us tell a
 * not-yet-due (`on_track`) cycle apart from an overdue one (`due` / `missed`).
 *
 * `hasClosedCycles` reads `expectedShort` from the already-computed window
 * selection: a window holding zero expected (closed) doses means the
 * percentage rows are vacuous and the card should show a neutral state.
 */
/**
 * v1.15.10 — true when an intake event has already resolved the slot at
 * `slotAt`. A resolved slot is one the user took, deliberately skipped, or
 * the auto-miss cron flagged — any of which means the card must NOT keep
 * surfacing that slot as the next dose. Anchors on the snapped
 * `scheduledFor` (the canonical, exact path), falling back to the take
 * instant for a legacy row without one. A drifted anchor resolves its
 * nearest occurrence only, within the shared drift radius, so a sibling
 * slot closer than that radius is never swallowed; an ad-hoc row
 * (`scheduledFor === takenAt`) resolves only the slot it sits on. Same rule
 * as the list's next-due (`slot-resolution.ts`), so the cycle descriptor
 * and the card's due slot cannot disagree.
 */
function slotIsResolved(
  slotAt: Date,
  intakes: ComplianceIntakeInstant[],
  schedule: CanonicalSchedule,
  schedules: CanonicalSchedule[],
  ctx: RecurrenceContext,
  cache: NearestOccurrenceCache,
): boolean {
  for (const e of intakes) {
    const isResolved = e.skipped || e.autoMissed === true || e.takenAt !== null;
    if (!isResolved) continue;
    const ref = (e.scheduledFor ?? e.takenAt) as Date | undefined;
    if (!ref) continue;
    const adHoc =
      e.scheduledFor !== undefined &&
      e.takenAt !== null &&
      e.scheduledFor.getTime() === e.takenAt.getTime();
    const resolves = anchorResolvesOccurrence({
      anchor: ref,
      occurrenceAt: slotAt,
      radiusMs: adHoc ? ADHOC_RESOLVE_EPSILON_MS : RESOLVE_RADIUS_MS,
      schedule,
      schedules,
      ctx,
      cache,
    });
    if (resolves) return true;
  }
  return false;
}

function skipsAfter(
  lastTake: Date | null,
  intakes: ComplianceIntakeInstant[],
): RollingSkip[] {
  return intakes.flatMap(({ skipped, autoMissed, scheduledFor, updatedAt }) =>
    skipped &&
    !autoMissed &&
    scheduledFor &&
    (!lastTake || scheduledFor > lastTake)
      ? [{ scheduledFor, updatedAt: updatedAt ?? scheduledFor }]
      : [],
  );
}

function planDoseOf(intake: ComplianceIntakeInstant): PlanDose[] {
  const { scheduledFor, attributionSource = "AUTO" } = intake;
  if (!scheduledFor) return [];
  return [
    {
      ...intake,
      scheduledFor,
      attributionSource,
      autoMissed: intake.autoMissed === true,
      updatedAt: intake.updatedAt ?? scheduledFor,
    },
  ];
}

/** Where a rolling plan stands: the last take, past the doses skipped since. */
export function rollingPositionOf(
  schedules: ComplianceSchedule[],
  ctx: ComplianceMedicationContext,
  intakes: ComplianceIntakeInstant[],
): Date | null {
  const lastIntakeAt = lastNonSkippedTakenAt(intakes) ?? ctx.lastIntakeAt;
  return anchorPastSkips(
    schedules.map((s, i) => toCanonicalSchedule(s, `position-${i}`)),
    { ...toRecurrenceCtx(ctx, "position"), lastIntakeAt },
    skipsAfter(lastIntakeAt, intakes),
  );
}

export function buildCurrentCycle(
  schedules: ComplianceSchedule[],
  ctx: ComplianceMedicationContext,
  now: Date,
  expectedShort: number,
  intakes?: ComplianceIntakeInstant[],
): CurrentCycle {
  const recurrenceCtx = toRecurrenceCtx(ctx, "compliance-cycle");
  const allIntakes = intakes ?? [];

  // The open cycle's due instant + grace, picked as the SOONEST across every
  // schedule, always by the engine: the card asked for a rolling dose at the
  // last take plus N times 24 hours, so hours before the plan's own time.
  let dueAt: Date | null = null;
  let graceUntil: Date | null = null;
  const consider = (at: Date, grace: Date): void => {
    if (dueAt === null || at.getTime() < dueAt.getTime()) {
      dueAt = at;
      graceUntil = grace;
    }
  };

  const canonicals = schedules.map((s, i) =>
    toCanonicalSchedule(s, `compliance-cycle-${i}`),
  );
  const lastTake = anchorSinceSwitch(canonicals, ctx.scheduleRevisions, {
    ...recurrenceCtx,
    lastIntakeAt: lastNonSkippedTakenAt(allIntakes) ?? ctx.lastIntakeAt,
  });
  // Past the doses skipped since, like the list's next dose.
  const lastIntakeAt = anchorPastSkips(
    canonicals,
    { ...recurrenceCtx, lastIntakeAt: lastTake },
    skipsAfter(lastTake, allIntakes),
  );
  // Skips the anchor already went past must not answer the next dose as well.
  const rollingAnswers =
    lastIntakeAt === lastTake
      ? allIntakes
      : allIntakes.filter((e) => !e.skipped || e.autoMissed);
  // Several plans counted from the last dose have a count each, like the list.
  const planDoses =
    !ctx.autoMarkTaken && countsPlansApart(canonicals, ctx.oneShot)
      ? allIntakes.flatMap(planDoseOf)
      : null;
  const anchorOf = (plan: CanonicalSchedule) =>
    planDoses
      ? ownRollingAnchor({
          plan,
          plans: canonicals,
          ctx: { ...recurrenceCtx, lastIntakeAt: lastTake },
          doses: planDoses,
          now,
        })
      : lastIntakeAt;
  // The own count is past every take and skip; a dose closed as missed is not.
  const autoMissedOf = (plan: CanonicalSchedule) =>
    allIntakes.filter(
      (e) =>
        e.autoMissed &&
        e.scheduledFor &&
        isOnTimeOf(plan, e.scheduledFor, ctx.timeZone),
    );
  // A missed dose of one plan does not stand before the open one of another.
  const missed: Occurrence[] = [];
  const nearestCache: NearestOccurrenceCache = new Map();
  for (const canonical of canonicals) {
    if (canonical.scheduleType === "PRN") continue;
    const n = canonical.rollingIntervalDays;
    if (n !== null && n > 0) {
      const rollingCtx = {
        ...recurrenceCtx,
        lastIntakeAt: anchorOf(canonical),
      };
      let open = nextOccurrenceAfter(canonical, now, rollingCtx);
      // A skip or an auto-miss closes the occurrence without a take, so it
      // does not re-anchor the cadence; the next occurrence follows it by
      // the same interval (the list's next-due does the same).
      for (
        let step = 0;
        step < 64 &&
        open &&
        slotIsResolved(
          open.at,
          planDoses ? autoMissedOf(canonical) : rollingAnswers,
          canonical,
          canonicals,
          recurrenceCtx,
          nearestCache,
        );
        step++
      ) {
        open = advanceRollingOccurrence(canonical, open, rollingCtx);
      }
      if (open && planDoses && isPastCutoff(canonical, open.at, now)) {
        missed.push(open);
      } else if (open) consider(open.at, open.graceUntil);
      continue;
    }
    // v1.15.10 — advance past slots the user has already resolved. The
    // engine's `nextOccurrenceAfter` is purely time-anchored, so for a
    // twice-daily med it surfaces today's 19:00 slot in the afternoon even
    // after the user logged that dose early — the card then sticks on a
    // resolved past/present slot ("träge"). Walk occurrences forward and pick
    // the first one no intake has resolved (taken / skipped / auto-missed), so
    // a med whose remaining slots today are all logged advances to tomorrow's
    // first open slot. Bounded so a fully-logged-ahead history can't spin.
    let after = new Date(now.getTime() - 1);
    let picked: Occurrence | null = null;
    for (let step = 0; step < 64; step++) {
      const occ = nextOccurrenceAfter(canonical, after, recurrenceCtx);
      if (!occ) break;
      if (
        !slotIsResolved(
          occ.at,
          allIntakes,
          canonical,
          canonicals,
          recurrenceCtx,
          nearestCache,
        )
      ) {
        picked = occ;
        break;
      }
      // This slot is resolved — step strictly past it and keep looking.
      after = new Date(occ.at.getTime());
    }
    if (picked) consider(picked.at, picked.graceUntil);
  }

  if (dueAt === null) {
    for (const { at, graceUntil: until } of missed) consider(at, until);
  }

  const hasClosedCycles = expectedShort > 0;

  if (dueAt === null || graceUntil === null) {
    return {
      state: "none",
      nextDueAt: null,
      graceUntil: null,
      hasClosedCycles,
    };
  }

  // Narrow the union-mutated locals for the comparisons below.
  const due: Date = dueAt;
  const grace: Date = graceUntil;
  let state: CurrentCycleState;
  if (now.getTime() < due.getTime()) {
    state = "on_track";
  } else if (now.getTime() <= grace.getTime()) {
    state = "due";
  } else {
    state = "missed";
  }

  return { state, nextDueAt: due, graceUntil: grace, hasClosedCycles };
}
