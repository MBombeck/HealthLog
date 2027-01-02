/**
 * The dose ledger of one medication over a window: every expected slot with
 * its band and status, and every off-schedule take, from the same band
 * minter and attribution the compliance rate and the reminder worker use.
 *
 * Split out of `GET /api/medications/{id}/dose-history` so every reader that
 * needs the state of a dose (the history, the today list, the card's current
 * dose) reads one ledger rather than re-deriving windows of its own. The
 * resolved per-slot state lives in `./resolve.ts`.
 */
import {
  buildComplianceMedicationContext,
  COURSES_COMPLIANCE_SELECT,
  lastNonSkippedTakenAt,
} from "@/lib/analytics/compliance/types";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import type { SlotBand } from "@/lib/medications/scheduling/attribution";
import type { BandFamily } from "@/lib/medications/scheduling/band-minter";
import {
  buildExpectedLedger,
  openRollingDoses,
} from "@/lib/medications/scheduling/expected-ledger";
import {
  nearestAnchorBand,
  offerOpenDoses,
  type DoseHistoryRow,
  type HistoryIntake,
} from "@/lib/medications/scheduling/dose-history";
import { medicationWindow } from "@/lib/medications/course-window";
import type { RollingPlans } from "@/lib/medications/scheduling/rolling-plan-takes";
import type { PlanRow } from "@/lib/medications/scheduling/rolling-plans";
import { loadPlanRows } from "@/lib/medications/scheduling/rolling-plans-load";
import { loadRollingAnchors } from "@/lib/medications/scheduling/rolling-anchor";
import { dueSchedules } from "@/lib/medications/intake-tracking";
import { MEDICATION_SCHEDULE_ORDER } from "@/lib/medications/read-order";
import { dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import { userDayKey } from "@/lib/tz/format";

const DAY_MS = 24 * 60 * 60 * 1000;
/** The longest interval a plan counted from the last dose can have, about. */
const OFFER_AHEAD_MS = 366 * DAY_MS;

/** What the ledger needs of the medication row. */
export const DOSE_LEDGER_MEDICATION_INCLUDE = {
  schedules: { orderBy: MEDICATION_SCHEDULE_ORDER },
  // Archived schedule eras: past days mint against the schedule live THEN.
  scheduleRevisions: { orderBy: { validFrom: "asc" } },
  // Every course's slots, the same ones the compliance rate counts.
  courses: COURSES_COMPLIANCE_SELECT,
  // While paused, nothing was expected.
  pauseEras: { select: { pausedAt: true, resumedAt: true } },
} satisfies Prisma.MedicationInclude;

export type DoseLedgerMedication = Prisma.MedicationGetPayload<{
  include: typeof DOSE_LEDGER_MEDICATION_INCLUDE;
}>;

export interface DoseLedger {
  rows: DoseHistoryRow[];
  bands: SlotBand[];
  /**
   * The open dose of a rolling cadence, while it is on no row: the ledger
   * lists it only once it is taken or half a cycle late, so a reader asking
   * which doses are open finds it here.
   */
  openRollingBands: SlotBand[];
  /** Such a dose once its window is over: it stays the next one, overdue. */
  stillOpenRollingBands: SlotBand[];
  family: BandFamily;
  /** The read horizon: `to`, or later for a dose recorded ahead of its slot. */
  horizon: Date;
  /** The latest take the cadence re-anchors on (a rolling grid), or null. */
  lastIntakeAt: Date | null;
  /** `lastIntakeAt` moved past the doses skipped since: the next is counted from here. */
  rollingAnchor: Date | null;
  /** The plans that count from their own last dose, beside another plan. */
  rollingPlans?: RollingPlans;
  /** The window's intake rows the ledger placed (slot and ad-hoc alike). */
  intakes: HistoryIntake[];
  /** The rows past the window: a dose recorded for a slot days ahead. */
  intakesAhead: HistoryIntake[];
}

/**
 * Whether an open row stands for a dose that is no longer open. A plan
 * counted from the last dose keeps its slot at the minute of the take, so the
 * row put down for the planned time beforehand stays behind unanswered: it
 * said "due" until midnight about a dose just taken or skipped. An imported take
 * stands on its own minute under every plan, and leaves such a row as well.
 */
export function isLeftoverPlaceholder(
  medication: DoseLedgerMedication,
  ledger: DoseLedger,
  row: LedgerIntake,
): boolean {
  if (row.takenAt !== null || row.skipped || row.autoMissed) return false;
  const slots = ledger.rows.filter((r) => r.kind === "slot");
  if (slots.some((r) => r.intake?.id === row.id)) return false;
  const own = slots.filter((r) => +r.at === +row.scheduledFor);
  // A take recorded for another dose answers that one, wherever the clock
  // places it: 09:00 taken at 09:20 leaves the one of 09:30 open.
  const isAnsweredBy = ({ intake, at }: DoseHistoryRow) =>
    intake?.takenAt &&
    !slots.some((r) => +r.at !== +at && +r.at === +intake.scheduledFor);
  if (own.length > 0 && own.every(isAnsweredBy)) return true;
  return (
    countsFromLastDose(medication, row.scheduledFor) &&
    nearestAnchorBand(row.scheduledFor, ledger.openRollingBands) === null
  );
}

/**
 * Whether a take on its own minute is a scheduled dose: one of a plan counted
 * from the last dose, or an imported one.
 */
export function isTakeOnOwnSlot(
  _medication: DoseLedgerMedication,
  ledger: DoseLedger,
  row: LedgerIntake,
): boolean {
  return (
    row.takenAt !== null &&
    ledger.rows.some((r) => r.kind === "slot" && r.intake?.id === row.id)
  );
}

type LedgerIntake = Pick<
  HistoryIntake,
  "id" | "scheduledFor" | "takenAt" | "skipped" | "autoMissed"
>;

/**
 * Whether a plan counts from the last dose, or did at `at`: a dose taken under
 * it stays taken, and its row a leftover, when the plan is changed after.
 */
const countsFromLastDose = (medication: DoseLedgerMedication, at: Date) =>
  [medication.schedules, plansAt(medication)(at)].some((plans) =>
    plans.some((p) => p?.rollingIntervalDays),
  );

/** The columns {@link withoutAnsweredMisses} needs, for a reader that selects. */
export const ANSWERED_MISS_SELECT = {
  schedules: { select: { rollingIntervalDays: true } },
  scheduleRevisions: {
    where: { supersededByRevisionId: null },
    select: { validUntil: true, payload: true },
  },
} as const;

type Counted = { rollingIntervalDays?: number | null };

interface PlansOverTime {
  schedules: readonly Counted[];
  scheduleRevisions?: readonly {
    validUntil: Date;
    payload: unknown;
    supersededByRevisionId?: string | null;
  }[];
}

/** The plans in force at an instant. */
function plansAt(
  medication: PlansOverTime,
): (at: Date) => readonly (Counted | null)[] {
  const past = (medication.scheduleRevisions ?? [])
    .filter((r) => !r.supersededByRevisionId)
    .sort((a, b) => a.validUntil.getTime() - b.validUntil.getTime());
  return (at) => {
    const plans =
      past.find((r) => at < r.validUntil)?.payload ?? medication.schedules;
    return Array.isArray(plans) ? plans : [];
  };
}

/**
 * The interval of the plan in force at an instant, where that plan was the
 * only one and counted from the last dose; else null.
 */
function soleIntervalAt(
  medication: PlansOverTime,
): (at: Date) => number | null {
  const inForce = plansAt(medication);
  return (at) => {
    const plans = inForce(at);
    return plans.length === 1 ? (plans[0]?.rollingIntervalDays ?? null) : null;
  };
}

/**
 * The rows without a miss that was none. On a plan counted from the last dose
 * the reminder's row for the planned time stays open beside the take or skip
 * that answered it, and the nightly pass stamps it missed. Only a miss close
 * to an answer is dropped: one on another day was a dose nobody took. The
 * take or skip N days before, which the dose is counted from, is no answer.
 *
 * Beside another plan nothing is dropped, nor from the time of a plan on
 * fixed days: the take may have been the other plan's, and a dose nobody took
 * must not vanish.
 */
export function withoutAnsweredMisses<
  R extends {
    scheduledFor: Date;
    takenAt: Date | null;
    skipped: boolean;
    autoMissed: boolean;
  },
>(medication: PlansOverTime, rows: readonly R[], timeZone: string): R[] {
  const intervalAt = soleIntervalAt(medication);
  const day = (at: Date) =>
    dayKeyAsUtcMidnight(userDayKey(at, timeZone)).getTime() / DAY_MS;
  const answers = rows.flatMap((r) =>
    r.takenAt ? [r.takenAt] : r.skipped ? [r.scheduledFor] : [],
  );
  return rows.filter((r) => {
    if (!r.autoMissed || r.takenAt !== null || r.skipped) return true;
    const interval = intervalAt(r.scheduledFor);
    if (!interval) return true;
    const reach = Math.min(interval / 2, 1) * DAY_MS;
    return !answers.some(
      (at) =>
        Math.abs(at.getTime() - r.scheduledFor.getTime()) < reach &&
        day(r.scheduledFor) - day(at) !== interval,
    );
  });
}

/** What the window read selects of each intake row. */
const WINDOW_INTAKE_SELECT = {
  id: true,
  medicationId: true,
  scheduledFor: true,
  takenAt: true,
  skipped: true,
  autoMissed: true,
  // USER_PIN rows bind by anchor in the read ledger.
  attributionSource: true,
  // Per-intake dose override for the ledger's deviation hint.
  doseTaken: true,
  // Write provenance so the client can label how
  // each dose was recorded (Web / API / Reminder / Import / AppleHealth).
  source: true,
  // The history labels an automatically recorded dose.
  autoRecorded: true,
} satisfies Prisma.MedicationIntakeEventSelect;

export type WindowIntake = Prisma.MedicationIntakeEventGetPayload<{
  select: typeof WINDOW_INTAKE_SELECT;
}>;

interface WindowIntakes {
  events: WindowIntake[];
  /** The latest take before the window, or null. */
  anchorBefore: Date | null;
}

/**
 * The intakes each window needs, for many medications in two queries: the
 * rows anchored in a window or taken in it (a late take on an older slot is
 * an intake instant of the window), and of all the rows before it only the
 * latest take, the anchor a rolling grid re-starts from and the last intake
 * when none falls in the window. Earlier takes place no slot in the window.
 * The whole history used to be read on every open, so a medication taken for
 * years read thousands of rows to show at most a year.
 *
 * One read for every medication, from the earliest window start: the today
 * list resolved fifteen medications in nineteen round trips one after the
 * other. Each medication's own window is then cut from the shared rows, and
 * its anchor is the later of the shared anchor (before the earliest start)
 * and the latest take between the earliest start and its own.
 */
async function readWindowIntakesBatch(
  userId: string,
  windows: ReadonlyArray<{ medicationId: string; from: Date }>,
): Promise<Map<string, WindowIntakes>> {
  const out = new Map<string, WindowIntakes>();
  if (windows.length === 0) return out;
  const ids = [...new Set(windows.map((w) => w.medicationId))];
  const earliest = new Date(Math.min(...windows.map((w) => w.from.getTime())));
  const [events, anchors] = await Promise.all([
    prisma.medicationIntakeEvent.findMany({
      where: {
        medicationId: ids.length === 1 ? ids[0] : { in: ids },
        userId,
        deletedAt: null,
        OR: [
          { scheduledFor: { gte: earliest } },
          { takenAt: { gte: earliest } },
        ],
      },
      orderBy: [{ scheduledFor: "desc" }, { id: "desc" }],
      select: WINDOW_INTAKE_SELECT,
    }),
    // The newest take before the earliest start, per medication: one index
    // probe each on `(user_id, medication_id, taken_at)`.
    ids.length === 1
      ? anchorOfOne(userId, ids[0]!, earliest)
      : prisma.$queryRaw<Array<{ medicationId: string; takenAt: Date }>>`
      SELECT m.id AS "medicationId", e.taken_at AS "takenAt"
      FROM unnest(${ids}::text[]) AS m(id)
      CROSS JOIN LATERAL (
        SELECT taken_at
        FROM medication_intake_events
        WHERE user_id = ${userId}
          AND medication_id = m.id
          AND deleted_at IS NULL
          AND skipped = false
          AND scheduled_for < ${earliest}
          AND taken_at < ${earliest}
        ORDER BY taken_at DESC
        LIMIT 1
      ) e
    `,
  ]);
  const anchorByMedication = new Map(
    anchors.map((a) => [a.medicationId, a.takenAt]),
  );
  const eventsByMedication = new Map<string, WindowIntake[]>();
  for (const e of events) {
    // One medication's read is keyed by it alone (`medicationId` equality).
    const key = ids.length === 1 ? ids[0]! : e.medicationId;
    const list = eventsByMedication.get(key);
    if (list) list.push(e);
    else eventsByMedication.set(key, [e]);
  }
  for (const { medicationId, from } of windows) {
    const rows = eventsByMedication.get(medicationId) ?? [];
    const f = from.getTime();
    let anchor = anchorByMedication.get(medicationId)?.getTime() ?? null;
    const inWindow: WindowIntake[] = [];
    for (const e of rows) {
      const t = e.takenAt?.getTime() ?? null;
      if (e.scheduledFor.getTime() >= f || (t !== null && t >= f)) {
        inWindow.push(e);
      } else if (!e.skipped && t !== null && (anchor === null || t > anchor)) {
        anchor = t;
      }
    }
    out.set(medicationId, {
      events: inWindow,
      anchorBefore: anchor === null ? null : new Date(anchor),
    });
  }
  return out;
}

/** The newest take of one medication before `from`, as the batch reads it. */
async function anchorOfOne(
  userId: string,
  medicationId: string,
  from: Date,
): Promise<Array<{ medicationId: string; takenAt: Date }>> {
  const row = await prisma.medicationIntakeEvent.findFirst({
    where: {
      medicationId,
      userId,
      deletedAt: null,
      skipped: false,
      scheduledFor: { lt: from },
      takenAt: { lt: from },
    },
    orderBy: [{ takenAt: "desc" }, { id: "desc" }],
    select: { takenAt: true },
  });
  return row?.takenAt ? [{ medicationId, takenAt: row.takenAt }] : [];
}

export interface DoseLedgerInput {
  medication: DoseLedgerMedication;
  from: Date;
  to: Date;
}

/**
 * The ledgers of many medications, by medication id, from two queries
 * whatever their number. Every reader that needs the dose state of more
 * than one medication goes through here, never through a loop of
 * `loadDoseLedger`.
 */
export async function loadDoseLedgers(input: {
  userId: string;
  userTz: string;
  now: Date;
  ledgers: readonly DoseLedgerInput[];
}): Promise<Map<string, DoseLedger>> {
  const [reads, answers] = await Promise.all([
    readWindowIntakesBatch(
      input.userId,
      input.ledgers.map((l) => ({
        medicationId: l.medication.id,
        from: l.from,
      })),
    ),
    loadPlanRows(
      prisma,
      input.userId,
      input.ledgers.map((l) => l.medication),
    ),
  ]);
  const windowOf = (id: string) =>
    reads.get(id) ?? { events: [], anchorBefore: null };
  const rollingAnchorOf = await loadRollingAnchors(prisma, {
    userId: input.userId,
    userTz: input.userTz,
    medications: input.ledgers.map(({ medication }) => ({
      id: medication.id,
      ...medicationWindow(medication),
      oneShot: medication.oneShot,
      createdAt: medication.createdAt,
      schedules: dueSchedules(medication),
      scheduleRevisions: medication.scheduleRevisions,
    })),
    lastIntakeAt: (id) => lastTakeIn(windowOf(id)),
  });
  const out = new Map<string, DoseLedger>();
  for (const l of input.ledgers) {
    const read = windowOf(l.medication.id);
    out.set(
      l.medication.id,
      composeDoseLedger({
        medication: l.medication,
        userTz: input.userTz,
        from: l.from,
        to: l.to,
        now: input.now,
        rollingAnchor: rollingAnchorOf(l.medication.id),
        answers: answers.get(l.medication.id),
        ...read,
      }),
    );
  }
  return out;
}

/**
 * The ledger of `medication` over `[from, to]`.
 *
 * `assumeTaken` adds takes that are not stored, each on its own instant, as
 * if they had been recorded: the slots a planned write would fill. A rolling
 * cadence re-anchors its grid at every take, so the slots after a gap only
 * appear once the slot before them counts as taken.
 */
export async function loadDoseLedger(input: {
  medication: DoseLedgerMedication;
  userId: string;
  userTz: string;
  from: Date;
  to: Date;
  now: Date;
  assumeTaken?: readonly Date[];
  /** Read `row` in place of the rows `ids`, or as if they were not there. */
  instead?: { ids: readonly string[]; row: WindowIntake | null };
}): Promise<DoseLedger> {
  if (!input.assumeTaken?.length && !input.instead) {
    const ledgers = await loadDoseLedgers({
      userId: input.userId,
      userTz: input.userTz,
      now: input.now,
      ledgers: [input],
    });
    return ledgers.get(input.medication.id) as DoseLedger;
  }
  const [reads, answers] = await Promise.all([
    readWindowIntakesBatch(input.userId, [
      { medicationId: input.medication.id, from: input.from },
    ]),
    loadPlanRows(prisma, input.userId, [input.medication], input.instead?.ids),
  ]);
  const recorded = answers.get(input.medication.id);
  const read = reads.get(input.medication.id) ?? {
    events: [],
    anchorBefore: null,
  };
  const events = read.events.filter((e) => !input.instead?.ids.includes(e.id));
  const taken = input.assumeTaken ?? [];
  const assumed: WindowIntake[] = taken.map((at, i) => ({
    id: `assumed-${i}`,
    medicationId: input.medication.id,
    scheduledFor: at,
    takenAt: at,
    skipped: false,
    autoMissed: false,
    attributionSource: "AUTO",
    doseTaken: null,
    source: "WEB",
    autoRecorded: false,
  }));
  if (input.instead?.row) assumed.push(input.instead.row);
  const lastTake = lastTakeIn({ ...read, events: [...events, ...assumed] });
  const anchorOf =
    input.instead &&
    (await loadRollingAnchors(prisma, {
      userId: input.userId,
      userTz: input.userTz,
      medications: [
        {
          id: input.medication.id,
          ...medicationWindow(input.medication),
          oneShot: input.medication.oneShot,
          createdAt: input.medication.createdAt,
          schedules: dueSchedules(input.medication),
          scheduleRevisions: input.medication.scheduleRevisions,
        },
      ],
      lastIntakeAt: () => lastTake,
      without: input.instead.ids,
    }));
  return composeDoseLedger({
    medication: input.medication,
    userTz: input.userTz,
    from: input.from,
    to: input.to,
    now: input.now,
    rollingAnchor: anchorOf?.(input.medication.id),
    events: [...events, ...assumed],
    answers: recorded && [...recorded, ...assumed],
    anchorBefore: read.anchorBefore,
  });
}

/** The latest take of a window, or the one before it. */
function lastTakeIn({ events, anchorBefore }: WindowIntakes): Date | null {
  return lastNonSkippedTakenAt([
    ...events,
    ...(anchorBefore ? [{ takenAt: anchorBefore, skipped: false }] : []),
  ]);
}

/** The ledger from its intakes: pure, no database. */
function composeDoseLedger(input: {
  medication: DoseLedgerMedication;
  userTz: string;
  from: Date;
  to: Date;
  now: Date;
  events: WindowIntake[];
  anchorBefore: Date | null;
  /** Absent for assumed takes, which open no dose. */
  rollingAnchor?: Date | null;
  /** All answered doses, only where plans have takes of their own. */
  answers?: readonly PlanRow[];
}): DoseLedger {
  const { medication, userTz, from, to, now, anchorBefore } = input;
  const events = withoutAnsweredMisses(medication, input.events, userTz);

  const mapped = events.map((e) => ({
    id: e.id,
    scheduledFor: e.scheduledFor,
    takenAt: e.takenAt,
    skipped: e.skipped,
    autoMissed: e.autoMissed,
    pinned: e.attributionSource === "USER_PIN",
    doseTaken: e.doseTaken,
    source: e.source,
    autoRecorded: e.autoRecorded,
  }));

  const lastIntakeAt = lastTakeIn({ events, anchorBefore });
  const rollingAnchor = input.rollingAnchor ?? lastIntakeAt;

  // A dose may be recorded before its slot's own time: the dose window opens
  // up to two hours early, and a skip can be logged ahead. Such a row is
  // stored on the slot's anchor, which still lies after `to`, so a window
  // that ends at `to` dropped a dose the user had just recorded until the
  // slot's clock time passed (#1028). Extend the read horizon to the latest
  // anchor of a recorded row (taken or skipped) within a day of `to`, and no
  // further: pending reminder rows record nothing and never stretch it.
  const horizon = new Date(
    mapped.reduce((latest, e) => {
      const t = e.scheduledFor.getTime();
      const recorded = e.skipped || (e.takenAt !== null && e.takenAt <= to);
      return recorded && t > latest && t <= to.getTime() + DAY_MS ? t : latest;
    }, to.getTime()),
  );

  // Intakes whose slot anchor falls in the window. An ad-hoc take buckets on
  // its real time, but the ledger reads `scheduledFor` for the membership
  // partition, so filter on the stored anchor (a take snapped to an
  // out-of-window slot is excluded, matching the compliance read).
  const historyIntakes: HistoryIntake[] = mapped.filter(
    (e) => e.scheduledFor >= from && e.scheduledFor <= horizon,
  );

  const ledger = buildExpectedLedger({
    medicationId: medication.id,
    plan: buildComplianceMedicationContext(medication, lastIntakeAt, userTz),
    // With intake tracking off the live era expects nothing: the ledger shows
    // the doses that were recorded and the slots of archived eras, never a
    // missed slot minted from the record.
    schedules: dueSchedules(medication),
    from,
    to: horizon,
    now,
    // Rolling cadences anchor their retrospective grid at each logged intake.
    intakeInstants: mapped
      .filter((e) => !e.skipped && e.takenAt !== null && e.takenAt <= to)
      .map((e) => e.takenAt as Date)
      .concat(anchorBefore ? [anchorBefore] : [])
      .sort((a, b) => a.getTime() - b.getTime()),
    intakes: mapped,
    answers: input.answers,
    rollingAnchor,
  });

  const openRollingBands = openRollingDoses(ledger, mapped);

  return {
    // Beside another plan an early take can be an extra dose.
    rows: ledger.rollingPlans
      ? offerOpenDoses(
          ledger.rows,
          openRollingDoses(ledger, mapped, OFFER_AHEAD_MS),
          (id) => ledger.rollingPlans?.get(id)?.anchor ?? null,
        )
      : ledger.rows,
    bands: ledger.bands,
    openRollingBands,
    stillOpenRollingBands: ledger.stillOpenRollingBands(),
    family: ledger.family,
    horizon,
    lastIntakeAt,
    rollingAnchor,
    ...(ledger.rollingPlans && { rollingPlans: ledger.rollingPlans }),
    intakes: historyIntakes,
    intakesAhead: mapped.filter((e) => e.scheduledFor > horizon),
  };
}
