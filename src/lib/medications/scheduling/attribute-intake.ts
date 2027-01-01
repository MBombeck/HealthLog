/**
 * v1.15.18 — band-model intake→slot attribution for the WRITE + EDIT paths.
 *
 * The write-side counterpart to `tallyComplianceFromLedger` (the read-side
 * ledger): both consume the SAME shared band minter so a take is bound to a
 * slot identically wherever it is decided. This retires the wide ±6h
 * nearest-snap in `resolve-slot-instant.ts` (`snapToleranceMs`) that pulled a
 * 13:02 take onto the 19:00 slot and a 15:46 take onto the 07:00 slot.
 *
 * Given a medication's schedules, the user's timezone, a `takenAt`, and the
 * pre-fetched rolling-anchor instants, `attributeTakenToSlot` mints the day's
 * `SlotBand[]` (per schedule, never pooled into one minter call — audit
 * MEDIUM-9) and runs `attributeIntakeToSlot`:
 *
 *   - the take lands in a slot's band  → that slot's canonical anchor instant
 *     (`band.at`), which the caller writes as `scheduledFor` (snap to slot);
 *   - the take lands in no band        → `null`: an ad-hoc / PRN take the
 *     caller inserts standalone with `scheduledFor = takenAt`.
 *
 * PRN / empty / malformed schedules mint no bands (`hasExpectedSlots:false`)
 * and therefore always return `null` — every PRN intake is a standalone row.
 *
 * Pure / synchronous: no DB access. The caller `select`s the schedule columns
 * + threads `lastIntakeAt` / `intakeInstants` in (mirrors
 * `resolve-slot-instant.ts`).
 */
import { forgetSharedMinutes } from "@/lib/medications/scheduling/plan-line";
import type { PlanRow } from "@/lib/medications/scheduling/rolling-plans";
import { isTakeOfRollingPlan } from "@/lib/medications/scheduling/rolling-plans-load";
import {
  attributeIntakeToSlot,
  type SlotBand,
} from "@/lib/medications/scheduling/attribution";
import { type BandMinterMedication } from "@/lib/medications/scheduling/band-minter";
import { DOSE_WINDOW_DEFAULTS } from "@/lib/medications/scheduling/dose-window-defaults";
import {
  buildBandsForSchedulesWithEras,
  type ScheduleRevisionLike,
} from "@/lib/medications/scheduling/schedule-eras";
import { nearestAnchorBand } from "@/lib/medications/scheduling/dose-history";
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
  type WorkerMedicationRow,
  type WorkerScheduleRow,
} from "@/lib/medications/scheduling/worker-helpers";

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/** The medication projection the attributor reads (matches the write `select`). */
export interface AttributeIntakeMedication extends WorkerMedicationRow {
  schedules: WorkerScheduleRow[];
  /**
   * v1.16.3 — archived schedule eras, `validFrom` ascending. When present
   * the day bands around a historical `takenAt` mint from the era that was
   * live THEN, so an edit of an old take attributes against the old times.
   * Optional: callers without revisions keep the live-only behaviour.
   */
  scheduleRevisions?: ScheduleRevisionLike[];
  /** The rows `rollingPlans` were read from. */
  planRows?: readonly PlanRow[];
}

export interface AttributeTakenInput {
  medication: AttributeIntakeMedication;
  userTz: string;
  /** The real intake instant whose slot we resolve. */
  takenAt: Date;
  /**
   * Latest non-tombstoned `takenAt` for the medication — anchors the rolling
   * retrospective grid's next-due. Pass `null` when unknown / not rolling.
   */
  lastIntakeAt?: Date | null;
  /**
   * Non-skipped intake instants for the medication, ascending. REQUIRED for a
   * rolling cadence (the retrospective grid anchors AT each intake); ignored
   * otherwise.
   */
  intakeInstants?: Date[];
  /** Wall-clock reference; defaults to `takenAt`. Injectable for tests. */
  now?: Date;
}

export interface AttributeTakenResult {
  /**
   * The canonical slot anchor the take attributes to, or `null` for an ad-hoc
   * / PRN take (the caller inserts it standalone with `scheduledFor=takenAt`).
   */
  slotInstant: Date | null;
  /** on_time / late when matched, null when ad-hoc. */
  status: "on_time" | "late" | null;
  /** False for PRN / empty / malformed medications (no slot machinery). */
  hasExpectedSlots: boolean;
}

/**
 * Build the day's bands for every schedule of a medication, pooled into one
 * `SlotBand[]`. Bands are minted PER SCHEDULE (no tail clipping across
 * schedules), then pooled — each slot is claimed by ≤1 intake downstream, so
 * the union is safe (mirrors `tallyComplianceFromLedger`).
 */
export function buildMedicationDayBands(input: {
  medication: AttributeIntakeMedication;
  userTz: string;
  /** The instant whose local day's slots are minted (the take's own time). */
  around: Date;
  lastIntakeAt?: Date | null;
  intakeInstants?: Date[];
  now?: Date;
  /** Mint the open dose of a rolling plan too; see `openDoseTakesOver`. */
  includeOpenRollingOccurrence?: boolean;
}): { bands: SlotBand[]; hasExpectedSlots: boolean } {
  const schedules = input.medication.schedules ?? [];
  if (schedules.length === 0) {
    return { bands: [], hasExpectedSlots: false };
  }

  const bandMinterMedication: BandMinterMedication = {
    id: input.medication.id,
    startsOn: input.medication.startsOn,
    endsOn: input.medication.endsOn,
    oneShot: input.medication.oneShot,
    createdAt: input.medication.createdAt,
  };
  const ctx = buildRecurrenceContext({
    medication: input.medication,
    userTz: input.userTz,
    lastIntakeAt: input.lastIntakeAt ?? null,
  });
  const canonicalSchedules = schedules.map(buildCanonicalSchedule);

  // Minute-scale cadences: mint over the take's local day padded a day each
  // side so a slot near the local-midnight boundary (and any DST shift) is
  // still captured — mirrors `resolve-slot-instant.ts`.
  //
  // Day-scale cadences (weekly / rolling) need a wider mint range: a band's
  // late tail reaches `weeklyOnTimeDays + weeklyOverdueDays` days past its
  // anchor, so a take inside that tail sits several days AFTER the anchor —
  // a ±1-day range would never mint the anchor's band and the take would be
  // misfiled as ad-hoc. The minter widens its probe internally only for
  // family CLASSIFICATION, not for minting, so the range itself must cover
  // the band's full reach (derived from the configured / default windows,
  // plus a day of midnight/DST padding). Each schedule is minted narrow
  // first; a day-scale family is then re-minted over the wide range.
  const minuteScaleRange = {
    from: new Date(input.around.getTime() - ONE_DAY_MS),
    to: new Date(input.around.getTime() + ONE_DAY_MS),
  };
  const dayScaleReachDays =
    DOSE_WINDOW_DEFAULTS.weeklyOnTimeDays +
    DOSE_WINDOW_DEFAULTS.weeklyOverdueDays +
    1;
  const dayScaleRange = {
    from: new Date(input.around.getTime() - dayScaleReachDays * ONE_DAY_MS),
    to: new Date(input.around.getTime() + dayScaleReachDays * ONE_DAY_MS),
  };

  // v1.16.3 — bands mint era-aware: a historical `around` inside an archived
  // era gets THAT era's schedules. With no revisions the wrapper passes
  // straight through to the live-only minter.
  const mintEras = (range: { from: Date; to: Date }) =>
    buildBandsForSchedulesWithEras({
      medication: bandMinterMedication,
      schedules: canonicalSchedules,
      revisions: input.medication.scheduleRevisions ?? [],
      ctx,
      userTz: input.userTz,
      range,
      now: input.now ?? input.around,
      intakeInstants: input.intakeInstants,
      includeOpenRollingOccurrence: input.includeOpenRollingOccurrence,
    });
  let groups = mintEras(minuteScaleRange);
  // Day-scale families re-mint over the wide range (the same per-schedule
  // narrow-then-wide pass as before, applied per group).
  if (groups.some((g) => g.family === "weekly")) {
    const wide = mintEras(dayScaleRange).filter((g) => g.family === "weekly");
    groups = [...groups.filter((g) => g.family !== "weekly"), ...wide];
  }
  const bands: SlotBand[] = [];
  let hasExpectedSlots = false;
  for (const g of groups) {
    if (g.hasExpectedSlots) {
      hasExpectedSlots = true;
      bands.push(...g.bands);
    }
  }
  forgetSharedMinutes(bands.map((band) => band.at));
  return { bands, hasExpectedSlots };
}

/**
 * Whether the open dose of a plan counted from the last one has already taken
 * over from the slot the bands matched. The past slots of such a plan are its
 * takes, and nothing capped the late tail of the last one: it reaches five
 * days, past the next dose of a plan of two to five. What was decided about
 * that dose then landed on the one before it. With the open dose minted as
 * well, the tail ends where its window opens.
 *
 * Beside another plan the weekly dose is on time a day ahead, when a daily one
 * is late after an hour. The rule that gives a take to its plan decides then,
 * or a dose of the evening recorded after midnight would answer neither.
 */
function openDoseTakesOver(
  day: Parameters<typeof buildMedicationDayBands>[0],
  bands: readonly SlotBand[],
  matched: Date,
): boolean {
  if (!day.medication.schedules.some((s) => s.rollingIntervalDays !== null)) {
    return false;
  }
  const withOpen = buildMedicationDayBands({
    ...day,
    includeOpenRollingOccurrence: true,
  });
  const at = attributeIntakeToSlot(
    day.around,
    withOpen.bands,
  )?.band.at.getTime();
  if (bands.some((band) => band.at.getTime() === at)) return false;
  const { rollingPlans, planRows } = day.medication;
  const isTake = [...(rollingPlans?.values() ?? [])].some((plan) =>
    plan.takes.some((take) => take.getTime() === matched.getTime()),
  );
  return (
    !planRows ||
    isTake ||
    isTakeOfRollingPlan(day.medication, day.userTz, planRows, day.around)
  );
}

/**
 * Whether the matched band is the last take's own and the plan is past half
 * its interval since: the take is then the next dose, early, not the last one
 * reported again. The late tail of a take reaches five days, over the whole
 * interval of a plan of two to four.
 */
function belongsToNextRollingDose(
  day: Parameters<typeof buildMedicationDayBands>[0],
  slot: Date,
): boolean {
  const at = slot.getTime();
  const past = (days: number) =>
    day.around.getTime() - at > (days * ONE_DAY_MS) / 2;
  const { rollingPlans, schedules } = day.medication;
  if (rollingPlans) {
    return schedules.some(
      ({ id, rollingIntervalDays }) =>
        rollingIntervalDays !== null &&
        past(rollingIntervalDays) &&
        rollingPlans.get(id)?.takes.some((take) => take.getTime() === at),
    );
  }
  const intervals = schedules.flatMap((s) =>
    s.rollingIntervalDays ? [s.rollingIntervalDays] : [],
  );
  if (intervals.length === 0) return false;
  return (
    (day.intakeInstants ?? []).some((take) => take.getTime() === at) &&
    past(Math.min(...intervals))
  );
}

/**
 * Attribute a TAKEN intake to its scheduled slot via band membership, or
 * `null` when it falls in no band (ad-hoc / PRN). The next take of a rolling
 * plan is such a one: it is the slot itself.
 */
export function attributeTakenToSlot(
  input: AttributeTakenInput,
): AttributeTakenResult {
  const day = {
    medication: input.medication,
    userTz: input.userTz,
    around: input.takenAt,
    lastIntakeAt: input.lastIntakeAt,
    intakeInstants: input.intakeInstants,
    now: input.now ?? input.takenAt,
  };
  const { bands, hasExpectedSlots } = buildMedicationDayBands(day);

  if (!hasExpectedSlots) {
    return { slotInstant: null, status: null, hasExpectedSlots: false };
  }

  const matched = attributeIntakeToSlot(input.takenAt, bands);
  if (
    !matched ||
    belongsToNextRollingDose(day, matched.band.at) ||
    openDoseTakesOver(day, bands, matched.band.at)
  ) {
    return { slotInstant: null, status: null, hasExpectedSlots: true };
  }
  return {
    slotInstant: matched.band.at,
    status: matched.status,
    hasExpectedSlots: true,
  };
}

export interface ResolveForcedSlotBandInput {
  medication: AttributeIntakeMedication;
  userTz: string;
  /** The slot instant the client names. */
  slotInstant: Date;
  lastIntakeAt?: Date | null;
  intakeInstants?: Date[];
  now?: Date;
  /** Accept the open dose of a plan counted from the last take as well. */
  includeOpenRollingOccurrence?: boolean;
}

/**
 * The band of the real slot `slotInstant` names (its anchor within a minute,
 * either pass of a repeated clock time), or `null` when the instant is not a
 * slot: a client echoes the anchor it read, and its clock may drift. The band
 * carries the reach a take still counts for the slot in (`earlyStart` to
 * `overdueEnd`).
 */
export function resolveForcedSlotBand(
  input: ResolveForcedSlotBandInput,
): SlotBand | null {
  const { medication } = input;
  const named = (of: AttributeIntakeMedication): SlotBand | null => {
    const { bands, hasExpectedSlots } = buildMedicationDayBands({
      medication: of,
      userTz: input.userTz,
      around: input.slotInstant,
      lastIntakeAt: input.lastIntakeAt,
      intakeInstants: input.intakeInstants,
      now: input.now ?? input.slotInstant,
      includeOpenRollingOccurrence: input.includeOpenRollingOccurrence,
    });
    return hasExpectedSlots
      ? nearestAnchorBand(input.slotInstant, bands)
      : null;
  };
  const band = named(medication);
  if (band || !medication.rollingPlans || !input.includeOpenRollingOccurrence) {
    return band;
  }
  // Due before the plan was changed, the open dose of a plan counted from the
  // last one is still asked for, by the plan in force now.
  return named({
    ...medication,
    schedules: medication.schedules.filter((s) => s.rollingIntervalDays),
    scheduleRevisions: [],
  });
}

/** What the slot of a dose is decided from: the plans now and before. */
const SCHEDULE_SELECT = {
  id: true,
  windowStart: true,
  windowEnd: true,
  daysOfWeek: true,
  timesOfDay: true,
  reminderGraceMinutes: true,
  rrule: true,
  rollingIntervalDays: true,
  scheduleType: true,
  cyclicOnWeeks: true,
  cyclicOffWeeks: true,
  // The persisted per-dose window the band attribution honours so
  // the write/edit slot binding uses the SAME on-time window as the % + history.
  doseWindows: true,
  lineId: true,
} as const;

export const ATTRIBUTE_MEDICATION_SELECT = {
  id: true,
  startsOn: true,
  endsOn: true,
  endedAt: true,
  oneShot: true,
  createdAt: true,
  schedules: { select: SCHEDULE_SELECT },
  // Archived schedule eras: a write/edit at a historical instant
  // attributes against the era that was live at that takenAt.
  scheduleRevisions: {
    orderBy: { validFrom: "asc" },
    select: {
      id: true,
      validFrom: true,
      validUntil: true,
      payload: true,
      supersededByRevisionId: true,
    },
  },
} as const;
