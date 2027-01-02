/**
 * What was due, and what came of it: the one place that turns a medication's
 * plan and its intake rows into the slots that were expected and their state.
 *
 * Every figure and every list reads the rows built here. The compliance
 * ledger (`analytics/compliance/ledger.ts`) and the dose ledger
 * (`dose-state/ledger.ts`) used to mint the slots each on their own, and only
 * the first left a pause out: the card said 100 % while the history listed
 * the paused days as missed.
 *
 * A slot is expected when the plan in force then has it, it lies on a course
 * day, and the medication was not paused at that instant. A dose taken where
 * nothing was expected stays in the ledger as an off-schedule take.
 *
 * Pure: no database access.
 */
import { isOnOwnTime } from "@/lib/medications/scheduling/rows-before-change";
import {
  complianceMintWindow,
  courseIsOverAt,
  slotInsideCourses,
  type ComplianceMedicationContext,
} from "@/lib/analytics/compliance/types";
import type { SlotBand } from "@/lib/medications/scheduling/attribution";
import {
  buildBandsForSchedules,
  type BandFamily,
  type BandMinterMedication,
  type ScheduleBandGroup,
} from "@/lib/medications/scheduling/band-minter";
import {
  ANCHOR_EPSILON_MS,
  nearestAnchorBand,
  reconstructDoseHistory,
  type DoseHistoryRow,
  type HistoryIntake,
} from "@/lib/medications/scheduling/dose-history";
import { dateOnlyKey } from "@/lib/tz/date-only";
import { userDayKey } from "@/lib/tz/format";
import {
  isInPauseEra,
  pauseTookSlot,
} from "@/lib/medications/scheduling/pause-eras";
import type { CanonicalSchedule } from "@/lib/medications/scheduling/recurrence";
import { daysBetween } from "@/lib/medications/scheduling/counted-dates";
import { replacedByRollingDose } from "@/lib/medications/scheduling/replaced-dose";
import {
  removalOfSlots,
  timesOfRemovedDoses,
} from "@/lib/medications/scheduling/removed-doses";
import type { RollingPlans } from "@/lib/medications/scheduling/rolling-plan-takes";
import {
  buildBandsForSchedulesWithEras,
  erasOfPlan,
  rollingSince,
  withStartAsTimeOfDay,
} from "@/lib/medications/scheduling/schedule-eras";
import {
  rollingPlansOf,
  type PlanRow,
} from "@/lib/medications/scheduling/rolling-plans";
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
  type WorkerScheduleRow,
} from "@/lib/medications/scheduling/worker-helpers";

export interface ExpectedLedgerInput {
  medicationId: string;
  /** The course window, eras, pauses and courses of the medication. */
  plan: ComplianceMedicationContext;
  /** The live schedule rows; archived ones come from the plan's revisions. */
  schedules: readonly WorkerScheduleRow[];
  /** Slots are minted over `[from, to]`, both ends included. */
  from: Date;
  to: Date;
  now: Date;
  /** Non-skipped takes a rolling grid anchors on, ascending. */
  intakeInstants: Date[];
  /**
   * The rows to place on the slots. Those due outside the range are left out,
   * except a rolling dose due outside it and taken in it.
   */
  intakes: HistoryIntake[];
  /**
   * Every recorded dose, where `intakes` are those of the range alone: which
   * plan a take belongs to depends on the ones before (`rolling-plans.ts`).
   */
  answers?: readonly PlanRow[];
  /**
   * Where the open dose of a rolling cadence is counted from, past the doses
   * that were skipped (`rolling-anchor.ts`). Absent: the last take.
   */
  rollingAnchor?: Date | null;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export interface ExpectedLedger {
  rows: DoseHistoryRow[];
  /** The expected slots of the range. */
  bands: SlotBand[];
  family: BandFamily;
  /** The plans with takes of their own, beside another plan. */
  rollingPlans?: RollingPlans;
  /** The open dose of a rolling cadence, while it is on no row. */
  openRollingBands: (aheadMs?: number) => SlotBand[];
  /** See {@link stillOpenRollingDoses}. */
  stillOpenRollingBands: () => SlotBand[];
}

/**
 * One slot for plans due at the same minute: a medication stores one row
 * there, so they are one dose. With a slot each, the second could never be
 * answered and was asked for again right after the take. Where their windows
 * differ the dose has the span of both; a plan counted from the last dose
 * (`rolling`) keeps its own, which is days long.
 */
function onceAcrossPlans(
  bands: readonly SlotBand[],
  rolling: ReadonlySet<string | undefined>,
): SlotBand[] {
  const kept = new Map<number, SlotBand>();
  return bands.filter((band) => {
    const first = kept.get(band.at.getTime());
    if (!first) kept.set(band.at.getTime(), band);
    if (!first || first.scheduleId === band.scheduleId) return true;
    if (!rolling.has(first.scheduleId) && !rolling.has(band.scheduleId)) {
      const min = (a: Date, b: Date) => (a < b ? a : b);
      const max = (a: Date, b: Date) => (a > b ? a : b);
      Object.assign(first, {
        earlyStart: min(first.earlyStart, band.earlyStart),
        onTimeStart: min(first.onTimeStart, band.onTimeStart),
        onTimeEnd: max(first.onTimeEnd, band.onTimeEnd),
        overdueEnd: max(first.overdueEnd, band.overdueEnd),
      });
    }
    return false;
  });
}

/**
 * The slots still open when their dose was taken off the medication. Nobody is
 * asked for one any more, and it was not missed: the ledger has none of them,
 * and no row for a reminder that stood on one.
 *
 * Nor has the archived plan the open dose of a plan counted from the last one
 * whose rhythm or time was changed: it is the new plan's. On both it was asked
 * for twice, and once more after it was taken.
 *
 * Nor one of fixed days left open when its plan began to count from the last
 * one, once the new plan's own dose is due: the two are one dose, and a take
 * answers both. Until then it is asked for at its old time.
 */
function openWhenRemoved(
  { plan, intakes, intakeInstants, now, rollingAnchor }: ExpectedLedgerInput,
  schedules: readonly CanonicalSchedule[],
  rollingPlans: RollingPlans | undefined,
  openDoses: () => readonly SlotBand[],
) {
  const takesOf = (id = "") => rollingPlans?.get(id)?.takes ?? intakeInstants;
  const endOf = (id: string) =>
    plan.scheduleRevisions?.find((r) => id.startsWith(`rev:${r.id}:`))
      ?.validUntil;
  const removalOf = removalOfSlots({
    schedules,
    revisions: plan.scheduleRevisions ?? [],
    oneShot: plan.oneShot,
    timeZone: plan.timeZone,
  });
  const since = rollingSince(
    erasOfPlan(plan.scheduleRevisions ?? [], schedules, {
      oneShot: plan.oneShot,
    }),
  );
  const handedOn = new Map(
    [...since].flatMap(([id, to]) =>
      to === "rolling" ? [[id, endOf(id)]] : [],
    ),
  );
  const isReplaced = replacedByRollingDose(plan, schedules, {
    endOf,
    intakes,
    rollingPlans,
    due: () => openDoses().filter(({ at }) => at <= now),
  });
  const answered = new Set(
    intakes
      .filter((i) => i.takenAt || (i.skipped && !i.autoMissed))
      .map((i) => i.scheduledFor)
      .concat(intakeInstants)
      .map((at) => at.getTime()),
  );
  const gone = new Set<number>();
  const changedAt = Math.max(
    ...(plan.scheduleRevisions ?? [])
      .filter((r) => !r.supersededByRevisionId)
      .map((r) => +r.validUntil),
  );
  /**
   * A dose skipped before the change, at the time it would have by the plan
   * since. The plan counts on from after it, and no row stands on that time: it
   * was asked for again the next day, beside the dose that followed it.
   */
  const isPassedOver = ({ at, scheduleId = "" }: SlotBand): boolean => {
    const isLive = schedules.some(
      (s) => s.id === scheduleId && s.rollingIntervalDays !== null,
    );
    const own = rollingPlans?.get(scheduleId);
    const anchor = own ? own.anchor : rollingAnchor;
    const last = takesOf(scheduleId).at(-1);
    return (
      isLive &&
      Boolean(anchor && at <= anchor) &&
      (!last || (at > last && +last < changedAt))
    );
  };
  return {
    has: (slot: SlotBand): boolean => {
      if (!answered.has(+slot.at) && isPassedOver(slot)) return true;
      const removedAt = removalOf(slot);
      const at = slot.at.getTime();
      const handedOnAt = handedOn.get(slot.scheduleId ?? "");
      // Recorded for it after the change, the take is the new plan's.
      const isLater = ({ scheduledFor, takenAt }: HistoryIntake) =>
        +scheduledFor === at && takenAt !== null && takenAt >= handedOnAt!;
      if (
        handedOnAt !== undefined &&
        (!answered.has(at) || intakes.some(isLater))
      ) {
        const isLast = !takesOf(slot.scheduleId).some(
          (take) => take > slot.at && take < handedOnAt,
        );
        if (isLast) gone.add(at);
        return isLast;
      }
      // Counted again after fixed days in between: a take is the slot of its own.
      const changedAt = endOf(slot.scheduleId ?? "");
      const isTakenSince =
        since.get(slot.scheduleId ?? "") === "fixed" &&
        intakes.some(
          ({ scheduledFor, takenAt }) =>
            +scheduledFor === at &&
            takenAt !== null &&
            changedAt !== undefined &&
            takenAt > changedAt,
        );
      if ((!answered.has(at) || isTakenSince) && isReplaced(slot)) {
        gone.add(at);
        return true;
      }
      if (!removedAt || slot.overdueEnd <= removedAt || answered.has(at)) {
        return false;
      }
      gone.add(at);
      return true;
    },
    isGone: (at: Date, left: readonly SlotBand[]): boolean =>
      gone.has(at.getTime()) &&
      !left.some((slot) => slot.at.getTime() === at.getTime()),
  };
}

/**
 * Ends a date missed by a plan counted from the last dose where a later one was
 * skipped. The plan counts on from there, as it does from a take, and the date
 * is a missed one: with its window still running it was asked for again.
 */
function closerOfMissedDates(
  { answers, intakes, intakeInstants, rollingAnchor, now }: ExpectedLedgerInput,
  rollingPlans: RollingPlans | undefined,
) {
  const skippedOfAll = (answers ?? intakes)
    .filter((row) => row.skipped && !row.autoMissed)
    .map((row) => row.scheduledFor);
  return (band: SlotBand): SlotBand => {
    const own = rollingPlans?.get(band.scheduleId ?? "");
    const anchor = own ? own.anchor : rollingAnchor;
    const last = (own?.takes ?? intakeInstants).at(-1);
    if (!anchor || band.at > anchor || (last && band.at <= last)) return band;
    const skipped = own ? (own.skipped ?? []) : skippedOfAll;
    const isSkipped = skipped.some((at) => +at === +band.at);
    const later = skipped.filter((at) => at > band.at).map(Number);
    return isSkipped || later.length === 0
      ? band
      : {
          ...band,
          overdueEnd: new Date(Math.min(+band.overdueEnd, ...later, +now - 1)),
        };
  };
}

/**
 * Puts the dose a plan counted from the last one still waits for on the date it
 * has everywhere else. The minter counts it from the last take. A dose open
 * when the rhythm was changed keeps its date, so one dose was asked for under
 * two: the list named the 2nd, the card and the reminder the 3rd.
 */
function onOpenDate(
  { plan, intakes, intakeInstants, from }: ExpectedLedgerInput,
  schedules: readonly CanonicalSchedule[],
  rollingPlans: RollingPlans | undefined,
  openDoses: () => readonly SlotBand[],
) {
  const answered = new Set(
    intakes
      .filter((i) => i.takenAt || i.skipped || i.autoMissed)
      .map((i) => +i.scheduledFor),
  );
  return (band: SlotBand): SlotBand[] => {
    const last = (
      rollingPlans?.get(band.scheduleId ?? "")?.takes ?? intakeInstants
    ).at(-1);
    if ((last && band.at <= last) || answered.has(+band.at)) return [band];
    const open = openDoses().find((b) => b.scheduleId === band.scheduleId);
    if (!open) return [band];
    if (open.at < band.at) return open.at < from ? [] : [open];
    // Skipped since, the dose was followed by the plan's next date. A date
    // between the two was never one.
    const days = schedules.find(
      (s) => s.id === band.scheduleId,
    )?.rollingIntervalDays;
    const apart = daysBetween(band.at, open.at, plan.timeZone);
    return days && apart % days !== 0 ? [] : [band];
  };
}

/** The slots of each plan, and those that are a take, with its instant. */
function slotsOfPlans(
  groups: readonly ScheduleBandGroup[],
  { intakes, intakeInstants }: ExpectedLedgerInput,
  rollingPlans: RollingPlans | undefined,
  expected: (group: ScheduleBandGroup) => SlotBand[],
) {
  // One row answers both plans due at one minute, and is one dose: it is the
  // fixed plan's slot, not a second one at the take. So is a dose of fixed days
  // taken after the plan went over to counting from the last one.
  const fixedSlots = new Set(
    groups.flatMap((g) =>
      g.rolling ? [] : g.bands.map((band) => band.at.getTime()),
    ),
  );
  const shared = new Set(
    intakes.flatMap((i) =>
      i.takenAt && fixedSlots.has(i.scheduledFor.getTime())
        ? [i.takenAt.getTime()]
        : [],
    ),
  );
  // A plan counted from the last dose has a slot at every take, for that take.
  const slotsOfTakes = new Map<SlotBand, number>();
  // On the minute of a fixed dose it stays on the slot it was recorded for. One
  // slot for both, and the tablet due at the minute of an early injection was
  // asked for nowhere.
  const recordedFor = new Map(
    intakes.flatMap((i) =>
      i.takenAt &&
      +i.scheduledFor !== +i.takenAt &&
      fixedSlots.has(i.takenAt.getTime())
        ? [[i.takenAt.getTime(), i.scheduledFor]]
        : [],
    ),
  );
  const perPlan = groups.flatMap((g) => {
    const instants = g.rolling
      ? (rollingPlans?.get(g.scheduleId)?.takes ?? intakeInstants)
      : [];
    const takes = new Set(instants.map((at) => at.getTime()));
    const isOfTake = (band: SlotBand) => takes.has(band.at.getTime());
    // Of the takes alone: the daily dose put right to one in the afternoon
    // silenced the weekly one due at that minute.
    return expected(g)
      .filter((band) => !(isOfTake(band) && shared.has(band.at.getTime())))
      .map((band) => {
        if (!isOfTake(band)) return band;
        const takenAt = band.at.getTime();
        const slot = { ...band, at: recordedFor.get(takenAt) ?? band.at };
        slotsOfTakes.set(slot, takenAt);
        return slot;
      });
  });
  // Left open by the first plan and taken under a third, such a take is no
  // longer on the slot it was recorded for: that one was asked for again.
  const own = new Set(slotsOfTakes.values());
  const taken = new Set(
    intakes.flatMap((i) =>
      i.takenAt && own.has(+i.takenAt) ? [+i.scheduledFor] : [],
    ),
  );
  return {
    perPlan: perPlan.filter((b) => slotsOfTakes.has(b) || !taken.has(+b.at)),
    slotsOfTakes,
  };
}

/**
 * The takes of doses since taken off the medication, held on their slot: by the
 * clock the tablet of nine, taken early, answered the one of half past nine when
 * the other was taken off, and nobody was asked for that.
 */
function heldByTheirDose(
  intakes: readonly HistoryIntake[],
  bands: readonly SlotBand[],
  plan: ComplianceMedicationContext,
  schedules: readonly CanonicalSchedule[],
): HistoryIntake[] {
  const slots = new Set(bands.map(({ at }) => +at));
  const isRemoved = timesOfRemovedDoses({
    schedules,
    revisions: plan.scheduleRevisions ?? [],
    oneShot: plan.oneShot,
    timeZone: plan.timeZone,
  });
  return intakes.map((i) =>
    i.takenAt &&
    !i.pinned &&
    !slots.has(+i.scheduledFor) &&
    Math.abs(+i.takenAt - +i.scheduledFor) > ANCHOR_EPSILON_MS &&
    isRemoved(i.scheduledFor)
      ? { ...i, pinned: true }
      : i,
  );
}

export function buildExpectedLedger(
  input: ExpectedLedgerInput,
): ExpectedLedger {
  const { plan, from, to, now, intakeInstants, intakes } = input;
  // Expand over the span of every course; the slots between two courses are
  // dropped below.
  const window = complianceMintWindow(plan);
  const medication: BandMinterMedication = {
    id: input.medicationId,
    startsOn: window.startsOn,
    endsOn: window.endsOn,
    oneShot: plan.oneShot,
    createdAt: plan.createdAt,
  };
  const onePlan = buildRecurrenceContext({
    medication: { ...medication, endedAt: plan.endedAt },
    userTz: plan.timeZone,
    lastIntakeAt: plan.lastIntakeAt,
  });
  const schedules = input.schedules.map((s) =>
    withStartAsTimeOfDay(buildCanonicalSchedule(s), plan.oneShot),
  );
  const rollingPlans = rollingPlansOf({
    schedules,
    revisions: plan.scheduleRevisions,
    ctx: onePlan,
    rows: input.answers ?? intakes,
    until: to,
  });
  const ctx = rollingPlans ? { ...onePlan, rollingPlans } : onePlan;

  const pauses = { oneShot: plan.oneShot, pauseEras: plan.pauseEras ?? [] };
  const paused = (at: Date) =>
    pauseTookSlot(at, pauses, { rolling: false, timeZone: plan.timeZone, now });
  // A dose counted from the last one outlasts a pause, or its plan would wait
  // for it without a word.
  const pausedStill = (at: Date) =>
    isInPauseEra(
      at,
      pauses.pauseEras.filter((era) => !era.resumedAt),
      now,
    );

  const expectedBands = (
    all: ScheduleBandGroup[],
    isPaused = paused,
  ): SlotBand[] =>
    all.flatMap((g) =>
      g.bands
        .filter(({ at }) => slotInsideCourses(plan, at) && !isPaused(at))
        .map((band) => ({ ...band, scheduleId: g.scheduleId })),
    );

  const groups = buildBandsForSchedulesWithEras({
    medication,
    schedules,
    revisions: plan.scheduleRevisions ?? [],
    ctx,
    userTz: plan.timeZone,
    range: { from, to },
    now,
    intakeInstants,
  }).filter((g) => g.hasExpectedSlots);
  const openSince = (since: Date, isPaused: typeof paused, until: Date) =>
    expectedBands(
      buildBandsForSchedules({
        medication,
        schedules: schedules.filter((s) => s.rollingIntervalDays !== null),
        ctx: {
          ...ctx,
          lastIntakeAt: input.rollingAnchor ?? ctx.lastIntakeAt,
          ...(rollingPlans && {
            rollingPlans: new Map(
              [...rollingPlans].map(([id, { anchor }]) => [
                id,
                { takes: [], anchor },
              ]),
            ),
          }),
        },
        userTz: plan.timeZone,
        range: { from: since, to: until },
        now,
        // With no intake instants the minter answers the one occurrence
        // that follows the last take.
        intakeInstants: [],
        includeOpenRollingOccurrence: true,
      }),
      isPaused,
    );

  // A last take from before the start places no dose: the first is on the
  // start day (`rollingAnchor: "courseStart"`). A look past the ledger's range
  // meets the date that take alone would give.
  const start = plan.startsOn && dateOnlyKey(plan.startsOn);
  const openSinceStart = (until = to) =>
    openSince(new Date(0), pausedStill, until).filter(
      (band) => !start || userDayKey(band.at, plan.timeZone) >= start,
    );

  const closedByLaterSkip = closerOfMissedDates(input, rollingPlans);
  let open: SlotBand[] | undefined;
  const removed = openWhenRemoved(
    input,
    schedules,
    rollingPlans,
    () => (open ??= openSinceStart()),
  );
  const toOpenDate = onOpenDate(
    input,
    schedules,
    rollingPlans,
    () => (open ??= openSinceStart()),
  );
  const { perPlan, slotsOfTakes } = slotsOfPlans(
    groups,
    input,
    rollingPlans,
    (g) =>
      expectedBands([g])
        .filter((band) => !removed.has(band))
        .flatMap((band) =>
          g.rolling ? toOpenDate(closedByLaterSkip(band)) : [band],
        ),
  );
  const bands = onceAcrossPlans(
    perPlan,
    new Set(groups.filter((g) => g.rolling).map((g) => g.scheduleId)),
  );
  // A rolling plan's slot is the take itself, also when the dose was due
  // outside the range (taken at 8 for 9 o'clock, read at 8:05): without its
  // row the slot would read as due again or missed.
  const rollingSlots = new Set(
    expectedBands(groups.filter((g) => g.rolling)).map((b) => b.at.getTime()),
  );
  const inRange = (i: HistoryIntake) =>
    (i.scheduledFor >= from && i.scheduledFor <= to) ||
    (i.takenAt !== null && rollingSlots.has(i.takenAt.getTime()));

  const rows = reconstructDoseHistory(
    bands,
    // A placeholder or an automatic miss on a paused slot records nothing;
    // without its slot it would come back as an off-schedule row.
    heldByTheirDose(intakes, bands, plan, schedules).filter(
      (i) =>
        inRange(i) &&
        (i.takenAt !== null ||
          (!removed.isGone(i.scheduledFor, bands) &&
            (i.skipped || !paused(i.scheduledFor)))),
    ),
    now,
    plan.createdAt,
    slotsOfTakes,
    new Set(
      [
        ...[...(rollingPlans?.values() ?? [])].flatMap((p) => p.skipped ?? []),
        // On no slot because it could have meant either of two open doses.
        ...(rollingPlans && input.answers
          ? input.answers
              .filter((a) => a.skipped && isOnOwnTime(a))
              .map((a) => a.scheduledFor)
          : []),
      ].map((at) => at.getTime()),
    ),
    // One plan after the other overlaps at the change just as well.
    rollingPlans !== undefined ||
      (groups.some((g) => g.rolling) && groups.some((g) => !g.rolling)),
  );

  return {
    rows,
    bands,
    family: groups[0]?.family ?? "none",
    rollingPlans,
    // Alone an open dose older than the range is found past the ledger; beside
    // another plan the list has a later dose to name and does not look there.
    openRollingBands: (aheadMs = 0) => {
      const until = new Date(+to + aheadMs);
      return rollingPlans
        ? openSinceStart(until)
        : openSince(from, pausedStill, until);
    },
    stillOpenRollingBands: () =>
      plan.autoMarkTaken || courseIsOverAt(plan, now)
        ? []
        : stillOpenRollingDoses(openSinceStart(), plan, now),
  };
}

/**
 * The doses counted from the last one whose window is over. Nothing comes
 * after such a dose until it is taken or skipped, so it stays the next dose
 * under its own date, overdue, also once the nightly pass has counted it as
 * missed. A pause hides it until the resume, and a changed plan places it
 * anew: nothing else would ask for the medication again.
 *
 * Its cutoff has passed, and a client drops a dose past the cutoff: the band
 * carries one that lies ahead, moved by whole weeks so it does not change
 * from one read to the next. The reminders and the adherence rate read the
 * band as it was.
 */
function stillOpenRollingDoses(
  open: readonly SlotBand[],
  plan: ComplianceMedicationContext,
  now: Date,
): SlotBand[] {
  return open
    .filter(
      (band) =>
        band.overdueEnd < now && !plan.pauseEras?.some((era) => !era.resumedAt),
    )
    .map((band) => {
      const weeks = Math.floor((+now - +band.overdueEnd) / WEEK_MS) + 2;
      return {
        ...band,
        overdueEnd: new Date(+band.overdueEnd + weeks * WEEK_MS),
      };
    });
}

/** A dose taken at the minute another was due, and recorded for its own. */
const isForAnotherDose = ({ at, intake }: DoseHistoryRow): boolean =>
  Boolean(intake?.takenAt) &&
  +intake!.scheduledFor !== +intake!.takenAt! &&
  Math.abs(+intake!.scheduledFor - +at) > ANCHOR_EPSILON_MS;

/**
 * The open doses of the plans counted from the last dose: a skip or a
 * recorded miss answers one, and a slot of the ledger holds its place. Beside
 * another plan a missed slot does not: the daily dose of that minute is over,
 * the weekly one stays open until it is taken.
 */
export function openRollingDoses(
  ledger: ExpectedLedger,
  intakes: readonly Pick<
    HistoryIntake,
    "scheduledFor" | "skipped" | "autoMissed"
  >[],
  /** How far past the ledger's end a dose still to come is looked for. */
  aheadMs = 0,
): SlotBand[] {
  const answeredAt = intakes
    .filter((i) => i.skipped || i.autoMissed)
    .map((i) => i.scheduledFor);
  const onRow = new Set(
    ledger.rows
      .filter(
        (row) =>
          row.kind === "slot" &&
          (!ledger.rollingPlans ||
            (row.status !== "missed" && !isForAnotherDose(row))),
      )
      .map(({ at }) => at.getTime()),
  );
  // One from before the medication was entered is on no row, and stays open.
  const held = ledger.bands.filter(({ at }) => onRow.has(at.getTime()));
  const open = ledger.openRollingBands(aheadMs);
  return onceAcrossPlans(open, new Set(open.map((b) => b.scheduleId))).filter(
    (b) =>
      nearestAnchorBand(b.at, held) === null &&
      !answeredAt.some((at) => nearestAnchorBand(at, [b]) !== null),
  );
}
