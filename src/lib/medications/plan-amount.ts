/**
 * What the plans of a medication say about an amount, once it is known which
 * of them applies: the plan's text and units, or the medication's own where
 * the plan leaves them open.
 *
 * Client-safe and pure. `scheduling/slot-dose.ts` finds the plan of a slot and
 * asks here; the intake form asks here for a dose on no slot, so what it shows
 * is what the supply books.
 */
import { countInText, countedUnitOf, type SlotDose } from "./slot-dose-text";

/** What one plan says about its amount. */
export interface PlanAmount {
  dose: string | null;
  /** Its own units; null takes the medication's. */
  units: number | null;
  /** An as-needed plan: it has no slots. */
  asNeeded: boolean;
  /** The medication's text may speak for this plan (`comparePlans`). */
  shared: boolean;
  /** No plan compared with it has units of its own: the text always does. */
  inherits: boolean;
}

/** The medication's own text and units. */
export interface OwnAmount {
  dose: string | null;
  units: number;
}

/**
 * Mark which plans the medication's text may speak for. The plans without a
 * text have to take one count, and it is the medication's or every plan's.
 * "5 mg" on a plan of one tablet says that one tablet is 5 mg, so it does not
 * name the two of the plan beside it.
 *
 * An as-needed plan is compared with all of them, a scheduled one with the
 * scheduled ones only: what is taken as needed changes nothing about the
 * regular dose.
 */
export function comparePlans<
  P extends Pick<PlanAmount, "dose" | "units" | "asNeeded">,
>(
  plans: readonly P[],
  ownUnits: number,
): Array<P & Pick<PlanAmount, "shared" | "inherits">> {
  const compare = (group: readonly P[]) => {
    const count = (p: P) => p.units ?? ownUnits;
    const all = new Set(group.map(count));
    const plain = group.filter((p) => p.dose === null);
    const textless = new Set(plain.map(count));
    return {
      shared: textless.size === 1 && (textless.has(ownUnits) || all.size === 1),
      inherits: plain.every((p) => p.units === null),
    };
  };
  const scheduled = compare(plans.filter((p) => !p.asNeeded));
  const every = compare(plans);
  return plans.map((p) => ({ ...p, ...(p.asNeeded ? every : scheduled) }));
}

/** An amount other than the usual one that cannot be named. */
export const UNNAMED: SlotDose = {
  dose: null,
  units: null,
  unit: null,
  differs: true,
  ambiguous: false,
};
const AMBIGUOUS: SlotDose = { ...UNNAMED, ambiguous: true };

/** The amount one plan is for, for a dose still to be recorded. */
export function amountOfPlan(plan: PlanAmount, own: OwnAmount): SlotDose {
  const units = plan.units ?? own.units;
  if (plan.dose) {
    // "1 tablets" on a plan that takes two: one of them is out of date, and
    // nothing says which.
    const named = countInText(plan.dose);
    if (named && plan.units !== null && named.count !== plan.units) {
      return { ...UNNAMED, units: plan.units };
    }
    return {
      dose: plan.dose,
      units,
      unit: countedUnitOf(plan.dose, units),
      differs: plan.dose !== own.dose,
      ambiguous: false,
    };
  }
  const unit = countedUnitOf(own.dose, own.units);
  // Where the unit is certain the count is named. Otherwise the medication's
  // text stands when its plans take the same count: "10 mg" is right for two
  // tablets of 5 mg every time, and for neither slot when one takes a tablet
  // and the other two. A text that names another count than the slot takes
  // never does, unless no plan was given units at all: then nobody said
  // anything but the text.
  const counted = countInText(own.dose);
  const named = unit
    ? units === own.units
    : plan.inherits || (plan.shared && (!counted || counted.count === units));
  return {
    dose: named ? own.dose : null,
    units,
    unit,
    differs: !named,
    ambiguous: false,
  };
}

const sameAmount = (a: SlotDose | null, b: SlotDose | null) =>
  a?.dose === b?.dose && a?.units === b?.units;

/** The one amount of the plans on one instant; ambiguous when they differ. */
export function oneAmount(amounts: readonly SlotDose[]): SlotDose | null {
  const [first] = amounts;
  if (!first) return null;
  return amounts.every((a) => sameAmount(a, first)) ? first : AMBIGUOUS;
}

/**
 * The plan of a dose on no slot: the as-needed one, or one of several that
 * agree in text and units. `own` when there is none, for then the medication's
 * own amount applies, never a scheduled plan's; `unclear` when they disagree.
 * Not asked where all plans count from the last dose: every take is theirs.
 */
export function offSlotPlan<
  P extends Pick<PlanAmount, "dose" | "units" | "asNeeded">,
>(plans: readonly P[], own: OwnAmount): P | "own" | "unclear" {
  const asNeeded = plans.filter((p) => p.asNeeded);
  const [first] = asNeeded;
  if (!first) return "own";
  const agree = asNeeded.every(
    (p) =>
      p.dose === first.dose &&
      (p.units ?? own.units) === (first.units ?? own.units),
  );
  if (!agree) return "unclear";
  return asNeeded.find((p) => p.units !== null) ?? first;
}

/** A medication with its plans in force, as the medication reads serve it. */
export interface OfferedMedication {
  dose?: string | null;
  unitsPerDose?: number | null;
  schedules: ReadonlyArray<{
    dose?: string | null;
    unitsPerDose?: number | null;
    scheduleType?: string | null;
    rollingIntervalDays?: number | null;
  }>;
}

/** What the take being offered counts for. */
export type OfferFor =
  /** A slot, with the amount the server resolved; null when it knows none. */
  | { kind: "slot"; slotDose: SlotDose | null | undefined }
  /** No slot: an as-needed or an extra dose. */
  | { kind: "extra" }
  /** Not known yet: the slots of the day are still being read. */
  | { kind: "unknown" }
  /** Not known at all: the slots of the day could not be read. */
  | { kind: "unread" };

/**
 * The amount a take is offered with. Always an answer when the medication has
 * a dose at all: the amount, or the hint that points to the plan, so a form
 * never stands empty without saying why.
 *
 *  - a slot: its own, else the one every scheduled plan shares;
 *  - no slot: what the supply will book, the as-needed plan's or else the
 *    medication's own (`offSlotPlan`);
 *  - not known which: only an amount that is right either way;
 *  - only plans that count from the last dose: every take is a dose of theirs,
 *    an extra one included, for the plan counts on from it.
 */
export function doseToOffer(
  target: OfferFor,
  medication: OfferedMedication,
): SlotDose | null {
  if (target.kind === "slot" && target.slotDose) return target.slotDose;
  const own: OwnAmount = {
    dose: medication.dose || null,
    units: medication.unitsPerDose || 1,
  };
  const plans = comparePlans(
    medication.schedules.map((s) => ({
      dose: s.dose || null,
      units: s.unitsPerDose || null,
      asNeeded: s.scheduleType === "PRN",
    })),
    own.units,
  );
  const ownAmount: SlotDose | null = own.dose
    ? {
        dose: own.dose,
        units: own.units,
        unit: countedUnitOf(own.dose, own.units),
        differs: false,
        ambiguous: false,
      }
    : null;

  const scheduled = plans.filter((p) => !p.asNeeded);
  const shared = oneAmount(scheduled.map((p) => amountOfPlan(p, own)));
  const onSlot = shared?.ambiguous ? UNNAMED : (shared ?? ownAmount);
  if (target.kind === "slot") return onSlot;

  const plan = offSlotPlan(plans, own);
  const offSlot =
    plan === "own"
      ? ownAmount
      : plan === "unclear"
        ? AMBIGUOUS
        : amountOfPlan(plan, own);
  const onlyRolling =
    plans.length > 0 &&
    medication.schedules.every((s) => s.rollingIntervalDays);
  if (onlyRolling) return onSlot;
  if (scheduled.length === 0 || sameAmount(onSlot, offSlot)) return offSlot;
  if (target.kind === "unknown") return null;
  return target.kind === "unread" ? AMBIGUOUS : offSlot;
}
