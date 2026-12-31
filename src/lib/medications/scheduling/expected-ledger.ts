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
  reconstructDoseHistory,
  type DoseHistoryRow,
  type HistoryIntake,
} from "@/lib/medications/scheduling/dose-history";
import { placeTakes } from "@/lib/medications/scheduling/slots-of-takes";
import { dateOnlyKey } from "@/lib/tz/date-only";
import { userDayKey } from "@/lib/tz/format";
import {
  isInPauseEra,
  pauseTookSlot,
} from "@/lib/medications/scheduling/pause-eras";
import {
  buildBandsForSchedulesWithEras,
  withStartAsTimeOfDay,
} from "@/lib/medications/scheduling/schedule-eras";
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
   * Where the open dose of a rolling cadence is counted from, past the doses
   * that were skipped (`rolling-anchor.ts`). Absent: the last take.
   */
  rollingAnchorOf?: (scheduleId: string) => Date | null;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export interface ExpectedLedger {
  rows: DoseHistoryRow[];
  /** The expected slots of the range. */
  bands: SlotBand[];
  family: BandFamily;
  /** The open dose of a rolling cadence, while it is on no row. */
  openRollingBands: () => SlotBand[];
  /** See {@link stillOpenRollingDoses}. */
  stillOpenRollingBands: () => SlotBand[];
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
  const ctx = buildRecurrenceContext({
    medication: { ...medication, endedAt: plan.endedAt },
    userTz: plan.timeZone,
    lastIntakeAt: plan.lastIntakeAt,
  });
  const schedules = input.schedules.map((s) =>
    withStartAsTimeOfDay(buildCanonicalSchedule(s), plan.oneShot),
  );

  const pauses = { oneShot: plan.oneShot, pauseEras: plan.pauseEras ?? [] };
  const paused = (at: Date) =>
    pauseTookSlot(at, pauses, { rolling: false, timeZone: plan.timeZone, now });
  const expected = (band: SlotBand) =>
    slotInsideCourses(plan, band.at) && !paused(band.at);

  // A dose counted from the last one outlasts a pause, or its plan would wait
  // for it without a word.
  const expectedPastPauses = (band: SlotBand) =>
    slotInsideCourses(plan, band.at) &&
    !isInPauseEra(
      band.at,
      pauses.pauseEras.filter((era) => !era.resumedAt),
      now,
    );

  const expectedBands = (
    all: ScheduleBandGroup[],
    isExpected = expected,
  ): SlotBand[] =>
    all.flatMap((g) =>
      g.bands
        .filter(isExpected)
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
  const rolling = expectedBands(groups.filter((g) => g.rolling));
  // A rolling plan's slot is the take itself, also when the dose was due
  // outside the range (taken at 8 for 9 o'clock, read at 8:05): without its
  // row the slot would read as due again or missed.
  const rollingSlots = new Set(rolling.map((b) => b.at.getTime()));
  const inRange = (i: HistoryIntake) =>
    (i.scheduledFor >= from && i.scheduledFor <= to) ||
    (i.takenAt !== null && rollingSlots.has(i.takenAt.getTime()));

  // A placeholder or an automatic miss on a paused slot records nothing;
  // without its slot it would come back as an off-schedule row.
  const recorded = intakes.filter(
    (i) =>
      inRange(i) &&
      (i.takenAt !== null || i.skipped || !paused(i.scheduledFor)),
  );
  const { bands, placed } = placeTakes({
    calendar: expectedBands(groups.filter((g) => !g.rolling)),
    rolling,
    takeInstants: new Set(intakeInstants.map((at) => at.getTime())),
    intakes: recorded,
  });
  const rows = reconstructDoseHistory(
    bands,
    recorded,
    now,
    plan.createdAt,
    placed,
  );

  const openSince = (since: Date, isExpected: typeof expected) =>
    expectedBands(
      schedules
        .filter((s) => s.rollingIntervalDays !== null)
        .flatMap((schedule) =>
          buildBandsForSchedules({
            medication,
            schedules: [schedule],
            ctx: {
              ...ctx,
              lastIntakeAt: input.rollingAnchorOf
                ? input.rollingAnchorOf(schedule.id)
                : ctx.lastIntakeAt,
            },
            userTz: plan.timeZone,
            range: { from: since, to },
            now,
            // With no intake instants the minter answers the one occurrence
            // that follows the last take.
            intakeInstants: [],
            includeOpenRollingOccurrence: true,
          }),
        ),
      isExpected,
    );

  // A last take from before the start places no dose: the first is on the
  // start day (`rollingAnchor: "courseStart"`). A look past the ledger's range
  // meets the date that take alone would give.
  const start = plan.startsOn && dateOnlyKey(plan.startsOn);

  return {
    rows,
    bands,
    family: groups[0]?.family ?? "none",
    openRollingBands: () => openSince(from, expected),
    // Beside another plan the takes of both would be counted as its own. One
    // for as needed asks for no dose and is none.
    stillOpenRollingBands: () =>
      schedules.filter((s) => s.scheduleType !== "PRN").length > 1 ||
      plan.autoMarkTaken ||
      courseIsOverAt(plan, now)
        ? []
        : stillOpenRollingDoses(
            openSince(new Date(0), expectedPastPauses).filter(
              (band) => !start || userDayKey(band.at, plan.timeZone) >= start,
            ),
            plan,
            now,
          ),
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
