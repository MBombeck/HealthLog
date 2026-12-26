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
 * An edit of an amount alone archives no era, so today's plan says nothing
 * about a dose of the past: only an archived plan with a dose text of its own
 * does, and the published amount is null otherwise. A dose that is still open
 * is for what the plan says now.
 *
 * Pure: no database access.
 */
import {
  complianceMintWindow,
  type ComplianceMedicationContext,
} from "@/lib/analytics/compliance/types";
import { occurrencesBetween } from "@/lib/medications/scheduling/recurrence";
import {
  segmentRangeIntoEras,
  withStartAsTimeOfDay,
  type ScheduleRevisionLike,
} from "@/lib/medications/scheduling/schedule-eras";
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
  type WorkerScheduleRow,
} from "@/lib/medications/scheduling/worker-helpers";
import {
  countInText,
  countedUnitOf,
  type SlotDose,
} from "@/lib/medications/slot-dose-text";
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
  schedules: true,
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

/** What one plan says about its amount. */
interface PlanAmount {
  dose: string | null;
  /** Its own units; null takes the medication's. */
  units: number | null;
  /** The archived plan did not record whether it had units of its own. */
  unitsUnrecorded: boolean;
  archived: boolean;
  /** The medication's text may speak for the plans without one (below). */
  shared: boolean;
  /** None of those plans has units of its own: the text always does. */
  inherits: boolean;
}

export interface SlotDoses {
  /**
   * The published amount of the slot at `at`. `open` marks a dose still to be
   * taken, for which the plan in force is what counts. Null when no plan has
   * a slot there, or when the amount of that time is not known.
   */
  publish(
    at: Date,
    options?: { open?: boolean; scheduleId?: string | null },
  ): SlotDose | null;
  /**
   * The units a dose recorded on `at` takes, as far as the plans tell. When
   * two plans disagree, and for a dose on no slot, they are the medication's.
   * `takenAt` tells the two kinds of row off the plans' times apart: an extra
   * dose is stored on its own take, while a slot whose time moved (the profile
   * zone changed) still belongs to one of the plans of its era.
   */
  units(at: Date, takenAt?: Date | null): { units: number; ambiguous: boolean };
}

const EPSILON_MS = 60_000;
/** Further than any clock change moves a wall time. */
const CHANGE_MS = 3 * 3_600_000;

function positive(value: Units): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return n > 0 ? n : null;
}

/** The amounts of every plan, live and archived, by schedule id. */
function planAmounts(
  medication: SlotDoseMedication,
  ownUnits: number,
): Map<string, PlanAmount> {
  type Said = Omit<PlanAmount, "shared" | "inherits">;
  const groups: Array<Array<[string, Said]>> = [
    medication.schedules.map((row) => [
      row.id,
      {
        dose: row.dose || null,
        units: positive(row.unitsPerDose),
        unitsUnrecorded: false,
        archived: false,
      },
    ]),
  ];
  for (const revision of medication.scheduleRevisions ?? []) {
    if (!Array.isArray(revision.payload)) continue;
    groups.push(
      revision.payload.map((raw, index) => {
        const entry = (raw ?? {}) as { dose?: unknown; unitsPerDose?: unknown };
        return [
          `rev:${revision.id}:${index}`,
          {
            dose:
              typeof entry.dose === "string" && entry.dose ? entry.dose : null,
            units: positive(entry.unitsPerDose as Units),
            unitsUnrecorded: entry.unitsPerDose === undefined,
            archived: true,
          },
        ];
      }),
    );
  }
  const out = new Map<string, PlanAmount>();
  for (const group of groups) {
    // The plans without a text take one count, and it is the medication's or
    // every plan's. "5 mg" on a plan of one tablet says that one tablet is
    // 5 mg, so it does not name the two of the plan beside it.
    const count = (p: { units: number | null }) => p.units ?? ownUnits;
    const all = new Set(group.map(([, p]) => count(p)));
    const plain = group.filter(([, p]) => p.dose === null);
    const textless = new Set(plain.map(([, p]) => count(p)));
    const inherits = plain.every(([, p]) => p.units === null);
    const shared =
      textless.size === 1 && (textless.has(ownUnits) || all.size === 1);
    for (const [id, plan] of group) out.set(id, { ...plan, shared, inherits });
  }
  return out;
}

/** Which plans have a slot at an instant, over `range`. */
function planFinder(
  medication: SlotDoseMedication,
  timeZone: string,
  range: { from: Date; to: Date },
): {
  at: (at: Date, scheduleId?: string | null) => Set<string>;
  ofEra: (at: Date) => string[];
} {
  const window = complianceMintWindow(medication);
  const ctx = buildRecurrenceContext({
    medication: {
      id: medication.id,
      ...window,
      endedAt: medication.endedAt,
      oneShot: medication.oneShot,
      createdAt: medication.createdAt,
    },
    userTz: timeZone,
    lastIntakeAt: null,
  });
  const eras = segmentRangeIntoEras(
    {
      from: new Date(range.from.getTime() - CHANGE_MS),
      to: new Date(range.to.getTime() + CHANGE_MS),
    },
    medication.scheduleRevisions ?? [],
    medication.schedules.map((s) =>
      withStartAsTimeOfDay(buildCanonicalSchedule(s), medication.oneShot),
    ),
    { oneShot: medication.oneShot },
  );
  const occurrences = eras
    .flatMap((era) =>
      era.schedules
        .filter((s) => s.rollingIntervalDays === null)
        .flatMap((s) => occurrencesBetween(s, era.from, era.to, ctx)),
    )
    .map((o) => ({ at: o.at.getTime(), scheduleId: o.scheduleId }))
    .sort((a, b) => a.at - b.at);

  const schedulesAt = (at: Date) =>
    eras.find((e) => at >= e.from && at <= e.to)?.schedules ?? [];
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
  const onCalendar = (at: Date): string[] => {
    const t = at.getTime();
    const here = between(t - EPSILON_MS, t + EPSILON_MS);
    // A row stored on the second pass of a repeated hour is the same slot.
    const found =
      here.length > 0
        ? here
        : between(t - CHANGE_MS, t - 1).filter((o) => {
            const second = secondPassOf(new Date(o.at), timeZone);
            return second && Math.abs(second.getTime() - t) <= EPSILON_MS;
          });
    return found.map((o) => o.scheduleId);
  };
  /**
   * A rolling cadence stands wherever the last take put it, so its slot has
   * no clock time to match: the only rolling plan of the era has it, and of
   * several the one with that time of day.
   */
  const onRolling = (at: Date): string[] => {
    const rolling = schedulesAt(at).filter(
      (s) => s.rollingIntervalDays !== null && s.scheduleType !== "PRN",
    );
    if (rolling.length < 2) return rolling.map((s) => s.id);
    const p = wallClockInTz(at, timeZone);
    const hhmm = `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
    const timed = rolling.filter(
      (s) => (s.timesOfDay[0] ?? s.windowStart) === hhmm,
    );
    return (timed.length > 0 ? timed : rolling).map((s) => s.id);
  };
  return {
    at: (at, scheduleId) => {
      const ids = new Set(onCalendar(at));
      if (scheduleId) ids.add(scheduleId);
      return ids.size > 0 ? ids : new Set(onRolling(at));
    },
    ofEra: (at) => schedulesAt(at).map((s) => s.id),
  };
}

const UNNAMED: SlotDose = {
  dose: null,
  units: null,
  unit: null,
  differs: true,
  ambiguous: false,
};
const AMBIGUOUS: SlotDose = { ...UNNAMED, ambiguous: true };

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
  const plansAt = (at: Date, scheduleId?: string | null) =>
    [...plans.at(at, scheduleId)].flatMap((id) => amounts.get(id) ?? []);

  const publishOne = (plan: PlanAmount, open: boolean): SlotDose | null => {
    if (!open && !(plan.archived && plan.dose)) return null;
    const units =
      plan.unitsUnrecorded || (!open && plan.units === null)
        ? null
        : (plan.units ?? own.units);
    if (plan.dose) {
      // "1 tablets" on a plan that takes two: one of them is out of date, and
      // nothing says which.
      const named = countInText(plan.dose);
      if (named && plan.units !== null && named.count !== plan.units) {
        return open ? { ...UNNAMED, units: plan.units } : null;
      }
      return {
        dose: plan.dose,
        units,
        unit: countedUnitOf(plan.dose, units),
        differs: plan.dose !== own.dose,
        ambiguous: false,
      };
    }
    if (units === null) return null;
    const unit = countedUnitOf(own.dose, own.units);
    // Where the unit is certain the count is named. Otherwise the
    // medication's text stands when its plans take the same count: "10 mg" is
    // right for two tablets of 5 mg every time, and for neither slot when one
    // takes a tablet and the other two. A text that names another count than
    // the slot takes never does, unless no plan was given units at all: then
    // nobody said anything but the text.
    const counted = countInText(own.dose);
    const named = unit
      ? units === own.units
      : plan.inherits ||
        (plan.shared && (!counted || counted.count === units));
    return {
      dose: named ? own.dose : null,
      units,
      unit,
      differs: !named,
      ambiguous: false,
    };
  };

  return {
    publish(at, { open = false, scheduleId } = {}) {
      const published = plansAt(at, scheduleId).map((p) => publishOne(p, open));
      const [first] = published;
      if (!first || published.includes(null)) return null;
      return published.every(
        (a) => a!.dose === first.dose && a!.units === first.units,
      )
        ? first
        : AMBIGUOUS;
    },
    units(at, takenAt) {
      const here = plansAt(at);
      const moved =
        here.length === 0 && takenAt && takenAt.getTime() !== at.getTime();
      const counts = new Set(
        (moved
          ? plans.ofEra(at).flatMap((id) => amounts.get(id) ?? [])
          : here
        ).map((p) => p.units ?? own.units),
      );
      return counts.size === 1
        ? { units: [...counts][0]!, ambiguous: false }
        : { units: own.units, ambiguous: counts.size > 1 };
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
 * The amount a reminder names: the one of the plan in force that owes the
 * slot, so a dose with a clock time of its own keeps the plan it came from.
 */
export function reminderSlotDose(
  medication: Omit<SlotDoseMedication, "scheduleRevisions">,
  timeZone: string,
  slot: { slotInstant: Date; scheduleId: string },
): SlotDose | null {
  return slotDosesAt({ ...medication, scheduleRevisions: [] }, timeZone, [
    slot.slotInstant,
  ]).publish(slot.slotInstant, { open: true, scheduleId: slot.scheduleId });
}
