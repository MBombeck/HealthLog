/**
 * Which amount a slot is for: the one resolution from a slot to the plan it
 * belongs to, and from the plan to its dose text and its units.
 *
 * A medication may carry several plans at the same time of day (a whole
 * tablet on Monday, half a one on Tuesday). Matching the clock time alone
 * took the first of them on every day. Here a slot belongs to the plan whose
 * own rhythm has an occurrence there, expanded by the same engine that mints
 * the slots, in the era the slot lies in. A slot a clock change moved keeps
 * the plan it came from.
 *
 * Two plans with different amounts on one instant are reported as ambiguous:
 * nothing is added up and none is dropped.
 *
 * A dose on no slot (as needed, or an extra one) is for the as-needed plan's
 * amount, else for the medication's own, never for a scheduled plan's. One
 * exception: where all plans count from the last dose, every take is a dose of
 * theirs, for they count on from it.
 *
 * An edit of an amount alone archives no era, so no amount is published for a
 * dose of the past: neither today's plan nor an archived one says what applied
 * then. A dose still to be recorded is for what the plan says now. A slot of
 * an archived plan with another amount than today's points to the plan: the
 * supply takes the units of that time.
 *
 * Pure: no database access.
 */
import {
  complianceMintWindow,
  type ComplianceMedicationContext,
} from "@/lib/analytics/compliance/types";
import {
  occurrencesBetween,
  type CanonicalSchedule,
} from "@/lib/medications/scheduling/recurrence";
import { type RollingPlans } from "@/lib/medications/scheduling/rolling-plan-takes";
import {
  rollingPlansOf,
  type PlanRow,
} from "@/lib/medications/scheduling/rolling-plans";
import {
  segmentRangeIntoEras,
  slotsOfEra,
  withStartAsTimeOfDay,
  type ScheduleRevisionLike,
} from "@/lib/medications/scheduling/schedule-eras";
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
  type WorkerScheduleRow,
} from "@/lib/medications/scheduling/worker-helpers";
import { isDoseToRecord } from "@/lib/medications/dose-state/resolve";
import { MEDICATION_SCHEDULE_ORDER } from "@/lib/medications/read-order";
import {
  amountOfPlan,
  comparePlans,
  offSlotPlan,
  oneAmount,
  UNNAMED,
  type PlanAmount,
} from "@/lib/medications/plan-amount";
import type { SlotDose } from "@/lib/medications/slot-dose-text";
import { secondPassOf, wallClockInTz } from "@/lib/tz/wall-clock";

/** A Decimal, a number, or null; read with `Number`. */
type Units = { toString(): string } | number | null | undefined;

export interface SlotDoseScheduleRow extends WorkerScheduleRow {
  dose?: string | null;
  unitsPerDose?: Units;
}

/** The medication row with its plans, as the readers load it. */
export interface SlotDoseMedication {
  id: string;
  dose?: string | null;
  unitsPerDose?: Units;
  startsOn: Date | null;
  endsOn: Date | null;
  endedAt: Date | null;
  oneShot: boolean;
  createdAt: Date;
  schedules: readonly SlotDoseScheduleRow[];
  scheduleRevisions?: ScheduleRevisionLike[];
  courses?: ComplianceMedicationContext["courses"];
  /**
   * The recorded doses, for a plan counted from the last dose
   * (`withRollingTakes`). Left out, such a plan may stand at its time of day
   * on any day.
   */
  rollingRows?: readonly PlanRow[];
}

/** The columns of {@link SlotDoseMedication}, for a reader that selects. */
export const SLOT_DOSE_MEDICATION_SELECT = {
  id: true,
  dose: true,
  unitsPerDose: true,
  startsOn: true,
  endsOn: true,
  endedAt: true,
  oneShot: true,
  createdAt: true,
  schedules: { orderBy: MEDICATION_SCHEDULE_ORDER },
  scheduleRevisions: {
    select: {
      id: true,
      validFrom: true,
      validUntil: true,
      payload: true,
      supersededByRevisionId: true,
    },
  },
  courses: { select: { startsOn: true, endsOn: true, endedAt: true } },
} as const;

/** What a stored take says about the slot it is on. */
export interface DoseRow {
  takenAt?: Date | null;
  /** `USER_PIN` on the take's own instant is a dose recorded as an extra. */
  attributionSource?: string;
}

export interface SlotDoses {
  /**
   * The published amount of a dose still to be recorded for the slot at `at`:
   * what the plan in force says. Null on no slot. For a slot of an archived
   * plan it is the amount when today's counterpart has the same one, else the
   * hint that it differs.
   */
  publish(at: Date, scheduleId?: string | null): SlotDose | null;
  /**
   * The units a dose recorded on `at` takes. On a slot they are its plan's; on
   * none the as-needed plan's, else the medication's, never a scheduled
   * plan's unless all count from the last dose. When the plans do not settle it, they are the medication's.
   */
  units(at: Date, row?: DoseRow): { units: number; ambiguous: boolean };
}

const EPSILON_MS = 60_000;
/** Further than any clock change moves a wall time. */
const CHANGE_MS = 3 * 3_600_000;

function positive(value: Units): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return n > 0 ? n : null;
}

/** What a plan says, with where it comes from. */
interface KnownPlan extends PlanAmount {
  id: string;
  archived: boolean;
  /** The archived plan did not record whether it had units of its own. */
  unitsUnrecorded: boolean;
}

/** The amounts of every plan, live and archived, by schedule id. */
function planAmounts(
  medication: SlotDoseMedication,
  ownUnits: number,
): Map<string, KnownPlan> {
  const out = new Map<string, KnownPlan>();
  const add = (
    plans: Array<
      Omit<KnownPlan, "shared" | "inherits" | "asNeeded"> & {
        scheduleType: unknown;
      }
    >,
  ) => {
    const compared = comparePlans(
      plans.map((p) => ({ ...p, asNeeded: p.scheduleType === "PRN" })),
      ownUnits,
    );
    for (const plan of compared) out.set(plan.id, plan);
  };
  add(
    medication.schedules.map((row) => ({
      id: row.id,
      dose: row.dose || null,
      units: positive(row.unitsPerDose),
      scheduleType: row.scheduleType,
      unitsUnrecorded: false,
      archived: false,
    })),
  );
  for (const revision of medication.scheduleRevisions ?? []) {
    if (!Array.isArray(revision.payload)) continue;
    add(
      revision.payload.map((raw, index) => {
        const entry = (raw ?? {}) as Record<string, unknown>;
        return {
          id: `rev:${revision.id}:${index}`,
          dose:
            typeof entry.dose === "string" && entry.dose ? entry.dose : null,
          units: positive(entry.unitsPerDose as Units),
          scheduleType: entry.scheduleType,
          unitsUnrecorded: entry.unitsPerDose === undefined,
          archived: true,
        };
      }),
    );
  }
  return out;
}

/** The rhythm of a plan, without its times. */
const rhythmOf = (s: CanonicalSchedule) =>
  JSON.stringify([
    s.scheduleType,
    s.rrule,
    s.daysOfWeek,
    s.rollingIntervalDays,
    s.cyclicOnWeeks,
    s.cyclicOffWeeks,
  ]);
const timesOf = (s: CanonicalSchedule) =>
  s.timesOfDay.length > 0 ? s.timesOfDay : [s.windowStart];

/** Which plans have a slot at an instant, over `range`. */
function planFinder(
  medication: SlotDoseMedication,
  timeZone: string,
  range: { from: Date; to: Date },
): {
  /** The plans whose slot the dose is on; none for a dose on no slot. */
  at: (at: Date, scheduleId?: string | null, row?: DoseRow) => string[];
  /** The as-needed plans in force at that time. */
  asNeeded: (at: Date) => string[];
  /** Today's plans that stand for an archived one, for a slot at `at`. */
  todaysFor: (id: string, at: Date) => string[];
} {
  const window = complianceMintWindow(medication);
  const contextAfter = (lastIntakeAt: Date | null) =>
    buildRecurrenceContext({
      medication: {
        id: medication.id,
        ...window,
        endedAt: medication.endedAt,
        oneShot: medication.oneShot,
        createdAt: medication.createdAt,
      },
      userTz: timeZone,
      lastIntakeAt,
    });
  const ctx = contextAfter(null);
  const live = medication.schedules.map((s) =>
    withStartAsTimeOfDay(buildCanonicalSchedule(s), medication.oneShot),
  );
  const eras = segmentRangeIntoEras(
    {
      from: new Date(range.from.getTime() - CHANGE_MS),
      to: new Date(range.to.getTime() + CHANGE_MS),
    },
    medication.scheduleRevisions ?? [],
    live,
    { oneShot: medication.oneShot },
  );
  const occurrences = eras
    .flatMap((era) =>
      era.schedules
        .filter((s) => s.rollingIntervalDays === null)
        .flatMap((s) =>
          slotsOfEra(era, s, ({ from, to }) =>
            occurrencesBetween(s, from, to, ctx),
          ),
        ),
    )
    .map((o) => ({ at: o.at.getTime(), scheduleId: o.scheduleId }))
    .sort((a, b) => a.at - b.at);

  let plansOf: RollingPlans | undefined;

  const schedulesAt = (at: Date) =>
    (
      eras.find((e) => e.movedIn.some((slot) => +slot === +at)) ??
      eras.find((e) => at >= e.from && at <= e.to)
    )?.schedules ?? [];
  /** The index of the first occurrence at or after `t`. */
  const firstFrom = (t: number): number => {
    let lo = 0;
    let hi = occurrences.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (occurrences[mid]!.at < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const between = (from: number, to: number) => {
    const out = [];
    for (let i = firstFrom(from); i < occurrences.length; i++) {
      if (occurrences[i]!.at > to) break;
      out.push(occurrences[i]!);
    }
    return out;
  };
  /** The occurrences nearest to `t`: 08:00 and 08:01 are two slots. */
  const near = (t: number) => {
    const here = between(t - EPSILON_MS, t + EPSILON_MS);
    const gap = Math.min(...here.map((o) => Math.abs(o.at - t)));
    return here.filter((o) => Math.abs(o.at - t) === gap);
  };
  const onCalendar = (at: Date): string[] => {
    const t = at.getTime();
    const here = near(t);
    // A row stored on the second pass of a repeated hour is the same slot.
    const found =
      here.length > 0
        ? here
        : between(t - CHANGE_MS, t - 1).filter((o) => {
            const second = secondPassOf(new Date(o.at), timeZone);
            return second && Math.abs(second.getTime() - t) < EPSILON_MS;
          });
    return found.map((o) => o.scheduleId);
  };
  const clockOf = (at: Date) => {
    const p = wallClockInTz(at, timeZone);
    return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
  };
  /**
   * The plans of `rolling` with a slot at `at`. It stands where the take
   * before it put it, or at the start of the course. Without the takes every
   * plan with that time of day may be meant.
   */
  const dueRolling = (
    rolling: readonly CanonicalSchedule[],
    at: Date,
    row?: DoseRow,
  ) => {
    const clock = clockOf(at);
    if (!medication.rollingRows) {
      return rolling.filter((s) => timesOf(s)[0] === clock);
    }
    plansOf ??= rollingPlansOf({
      schedules: live,
      revisions: medication.scheduleRevisions,
      ctx,
      rows: medication.rollingRows,
    });
    const from = new Date(at.getTime() - EPSILON_MS + 1);
    const to = new Date(at.getTime() + EPSILON_MS - 1);
    // By the instant: on the night the clocks change a slot has another time.
    return rolling.filter((s) => {
      const plan = plansOf?.get(s.id);
      const before = plan?.takes.findLast(
        (take) => take < at && take.getTime() !== row?.takenAt?.getTime(),
      );
      const after = contextAfter(
        before ?? (plan?.takes.length ? null : (plan?.anchor ?? null)),
      );
      return occurrencesBetween(s, from, to, after).length > 0;
    });
  };

  const ids = (plans: readonly CanonicalSchedule[]) => plans.map((s) => s.id);

  return {
    at: (at, scheduleId, row) => {
      const era = schedulesAt(at);
      const scheduled = era.filter((s) => s.scheduleType !== "PRN");
      const rolling = scheduled.filter((s) => s.rollingIntervalDays !== null);
      // A dose on no slot is stored on its own take (`ad-hoc-intake.ts`).
      const ownInstant = row?.takenAt?.getTime() === at.getTime();
      // A plan counted from the last dose has no fixed slots to find it by.
      // While no other plan could have been meant the dose is its own, one
      // stored on its take included, for its slot stands there and the plan
      // counts on from it.
      const onlyRolling = rolling.length === era.length ? rolling : [];
      if (ownInstant && row?.attributionSource === "USER_PIN") {
        return ids(onlyRolling);
      }
      const found = new Set([
        ...onCalendar(at),
        ...ids(dueRolling(rolling, at, row)),
      ]);
      if (scheduleId) found.add(scheduleId);
      if (found.size > 0) return [...found];
      if (ownInstant) return ids(onlyRolling);
      // A take since may have moved the plan's next slot on; the one at its
      // time of day is still its own, open or taken.
      const clock = clockOf(at);
      const timed = rolling.filter((s) => timesOf(s)[0] === clock);
      if (timed.length > 0) return ids(timed);
      if (!row?.takenAt) return ids(onlyRolling);
      // The time of a slot moved (the profile zone changed): it still belongs
      // to one of the plans that have slots.
      return ids(scheduled);
    },
    asNeeded: (at) =>
      ids(schedulesAt(at).filter((s) => s.scheduleType === "PRN")),
    todaysFor: (id, at) => {
      const then = schedulesAt(at).find((s) => s.id === id);
      if (!then) return [];
      const times = timesOf(then).length > 1 ? [clockOf(at)] : timesOf(then);
      const kind = live.filter(
        (s) => (s.scheduleType === "PRN") === (then.scheduleType === "PRN"),
      );
      const timed = kind.filter((s) =>
        timesOf(s).some((time) => times.includes(time)),
      );
      const same = timed.filter((s) => rhythmOf(s) === rhythmOf(then));
      return ids([same, timed, kind].find((group) => group.length > 0) ?? []);
    },
  };
}

/**
 * The amounts of a medication's slots over `[range.from, range.to]`. Every
 * plan is expanded once, so a year of history or an import costs one pass.
 */
export function slotDosesOf(
  medication: SlotDoseMedication,
  timeZone: string,
  range: { from: Date; to: Date },
): SlotDoses {
  const own = {
    dose: medication.dose || null,
    units: positive(medication.unitsPerDose) ?? 1,
  };
  const amounts = planAmounts(medication, own.units);
  const plans = planFinder(medication, timeZone, range);
  const known = (ids: readonly string[]) =>
    ids.flatMap((id) => amounts.get(id) ?? []);

  /**
   * The plans of a slot with the units they took. An archived plan that did
   * not record them took those of today's plan at that time; `null` when
   * today's plans do not agree on them.
   */
  const withUnits = (ids: readonly string[], at: Date): KnownPlan[] | null => {
    const out: KnownPlan[] = [];
    for (const id of ids) {
      const plan = amounts.get(id);
      if (!plan) continue;
      if (!plan.unitsUnrecorded) {
        out.push(plan);
        continue;
      }
      const today = known(plans.todaysFor(id, at));
      const counts = new Set(today.map((p) => p.units ?? own.units));
      if (counts.size > 1) return null;
      out.push({ ...plan, units: today.find((p) => p.units)?.units ?? null });
    }
    return out;
  };

  /** The amount of a plan; an archived one's only where it still holds. */
  const amountAt = (plan: KnownPlan, at: Date): SlotDose => {
    if (!plan.archived) return amountOfPlan(plan, own);
    const today = known(plans.todaysFor(plan.id, at));
    const holds = today.every(
      (p) =>
        (p.dose ?? own.dose) === (plan.dose ?? own.dose) &&
        (p.units ?? own.units) === (plan.units ?? own.units),
    );
    if (!holds) return UNNAMED;
    if (today.length > 0) {
      return oneAmount(today.map((p) => amountOfPlan(p, own))) ?? UNNAMED;
    }
    return plan.dose || plan.units ? UNNAMED : amountOfPlan(plan, own);
  };

  return {
    publish(at, scheduleId) {
      const on = withUnits(plans.at(at, scheduleId), at);
      return on ? oneAmount(on.map((plan) => amountAt(plan, at))) : UNNAMED;
    },
    units(at, row) {
      const unsettled = { units: own.units, ambiguous: true };
      const slot = plans.at(at, null, row);
      if (slot.length === 0) {
        const asNeeded = withUnits(plans.asNeeded(at), at);
        const plan = asNeeded ? offSlotPlan(asNeeded, own) : "unclear";
        if (plan === "unclear") return unsettled;
        return {
          units: (plan === "own" ? null : plan.units) ?? own.units,
          ambiguous: false,
        };
      }
      const on = withUnits(slot, at);
      const counts = new Set(on?.map((p) => p.units ?? own.units));
      return counts.size === 1
        ? { units: [...counts][0]!, ambiguous: false }
        : unsettled;
    },
  };
}

/** The amounts of a handful of slots, over the span they cover. */
export function slotDosesAt(
  medication: SlotDoseMedication,
  timeZone: string,
  instants: readonly Date[],
): SlotDoses {
  let from = instants[0] ?? new Date(0);
  let to = from;
  for (const at of instants) {
    if (at < from) from = at;
    if (at > to) to = at;
  }
  return slotDosesOf(medication, timeZone, { from, to });
}

/**
 * What a read of a dose publishes for its slot. A dose still to be recorded
 * has the amount. An older missed one has none, but can be recorded later, so
 * it says when the plan of that time took another amount than today's. An
 * answered one has nothing but what was written with it.
 */
export function slotDoseOf(
  doses: SlotDoses | undefined,
  dose: Parameters<typeof isDoseToRecord>[0],
  todayStart: Date,
  scheduleId?: string | null,
): SlotDose | null {
  const toRecord = isDoseToRecord(dose, todayStart);
  if (!toRecord && dose.state !== "missed") return null;
  const said = doses?.publish(dose.at, scheduleId) ?? null;
  // A plan in force always says its units: without them it was another one.
  const changed = said && !said.ambiguous && said.units === null;
  return toRecord || changed ? said : null;
}
