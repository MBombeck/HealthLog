/**
 * Today's medication block for the dashboard hero + summary tally.
 *
 * `buildMedsTodayBlock` is the one shared builder behind every surface
 * that answers "how is the medication day going?":
 *
 *   1. **Projection** — `projectTodayIntakesAndRecompute` idempotently
 *      mints the day's pending `MedicationIntakeEvent` rows for active
 *      schedules (same helper the intake route + dashboard summary use),
 *      so the tally below never under-counts a daily med whose rows the
 *      reminder worker has not minted yet.
 *   2. **Tally** — one today-window event read produces
 *      `scheduledToday` / `takenToday` / `skippedToday` with the exact
 *      semantics the summary route's compliance tile always had
 *      (taken = `takenAt !== null && !skipped`; tombstones excluded).
 *   3. **Next due** — every active medication's next dose
 *      (`dose-state/next-dose.ts`), the answer the list, the detail page and
 *      the assistant tools give. The block surfaces the earliest candidate,
 *      an overdue one first.
 *
 * Consumer contract (snapshot caching): `nextDueAt` / `nextDueOverdue`
 * are computed at build time and may be served from a cache. A
 * `nextDueAt` in the past with `nextDueOverdue: false` means the slot's
 * anchor passed AFTER the block was built — render the plain day
 * summary, never an overdue state, until a fresh block arrives.
 */
import { isModuleEnabled } from "@/lib/modules/gate";
import { isMedicationActiveAt } from "@/lib/medications/medication-active";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { projectTodayIntakesAndRecompute } from "@/lib/medications/scheduling/project-today-intakes";
import {
  DOSE_LEDGER_MEDICATION_INCLUDE,
  isLeftoverPlaceholder,
  isTakeOnOwnSlot,
} from "@/lib/medications/dose-state/ledger";
import { loadNextDosesWithLedgers } from "@/lib/medications/dose-state/next-dose";
import { buildCanonicalSchedule } from "@/lib/medications/scheduling/worker-helpers";
import type { WorkerScheduleRow } from "@/lib/medications/scheduling/worker-helpers";
import { formatInUserTz } from "@/lib/tz/format";
import { getUserTodayBounds, localHmAsUtc } from "@/lib/tz/local-day";
import {
  TRACKED_INTAKE_EVENT_WHERE,
  TRACKED_INTAKE_WHERE,
} from "@/lib/medications/intake-tracking";

export interface MedsTodayDueCandidate {
  medicationId: string;
  medicationName: string;
  dueAt: string;
  overdue: boolean;
  /** When the dose turns due by the resolver: its `dueAt` (ISO8601). */
  availableFrom: string;
  /**
   * When the dose's own window opens (ISO8601): the start of an explicit
   * per-dose window, else the slot instant itself. What "next dose at" names.
   * Optional only so older cached snapshots remain valid.
   */
  opensAt?: string;
}

/**
 * Which of today's intake rows are scheduled doses of the day, as one filter
 * on the tally read. Only tracked medications (#1033). An as-needed
 * medication schedules nothing, so its intakes (ad-hoc rows, `scheduledFor
 * === takenAt`) are not part of the day's total. A still-pending placeholder
 * of a medication paused since it was minted is no longer expected; an
 * actioned row of it is history and stays. (Ending a course tombstones the
 * placeholders after its moment, so `deletedAt` already takes those.)
 */
const SCHEDULED_DOSE_TODAY_WHERE = {
  medication: { ...TRACKED_INTAKE_EVENT_WHERE.medication, asNeeded: false },
  AND: [
    {
      OR: [
        { takenAt: { not: null } },
        { skipped: true },
        { autoMissed: true },
        { medication: { active: true } },
      ],
    },
  ],
} satisfies Prisma.MedicationIntakeEventWhereInput;

export interface MedsTodayBlock {
  /** Active medications (paused courses excluded). */
  activeCount: number;
  /** Intake-event rows scheduled in the user's local today (all states). */
  scheduledToday: number;
  /** Rows with `takenAt` set and not skipped. */
  takenToday: number;
  /** Rows the user deliberately skipped. */
  skippedToday: number;
  /**
   * The slot instants (ISO8601, ascending) of the rows `scheduledToday`
   * counts. Kept as instants rather than a "due so far" flag so a cached
   * snapshot still answers correctly later in the day: the Today fact checks
   * them against its own `now` to tell whether any dose was due yet (#173).
   * Optional only so snapshots cached before it stay valid; the live builder
   * always emits it.
   */
  scheduledTodayAt?: string[];
  /**
   * Earliest display-due instant across active medications (ISO8601),
   * or null when nothing is due (no schedules, course ended, all PRN).
   * May lie outside today — the consumer gates on the local day.
   */
  nextDueAt: string | null;
  /**
   * True when `nextDueAt` is an OPEN overdue slot (anchor passed, still
   * inside its catch-up band, unresolved). A cached `nextDueAt` in the
   * past with `nextDueOverdue: false` must render as the plain summary,
   * never as overdue — see the module doc.
   */
  nextDueOverdue: boolean;
  /** Name of the medication carrying `nextDueAt`; null when none due. */
  nextDueMedicationName: string | null;
  /**
   * Id of the medication carrying `nextDueAt`; null when none due. Threaded
   * through so a consumer (the Today digest's dose-window rail item) can
   * deep-link straight to the overdue medication's card instead of the bare
   * list.
   */
  nextDueMedicationId: string | null;
  /**
   * Every active medication's current display-due candidate. Optional only so
   * older cached snapshots remain valid; the live builder always emits it.
   */
  dueCandidates?: MedsTodayDueCandidate[];
}

const NO_MEDICATIONS: MedsTodayBlock = {
  activeCount: 0,
  scheduledToday: 0,
  takenToday: 0,
  skippedToday: 0,
  scheduledTodayAt: [],
  nextDueAt: null,
  nextDueOverdue: false,
  nextDueMedicationName: null,
  nextDueMedicationId: null,
  dueCandidates: [],
};

export async function buildMedsTodayBlock(
  prisma: PrismaClient,
  userId: string,
  userTz: string,
  now: Date,
): Promise<MedsTodayBlock> {
  // With the Medications module off the day holds no dose and nothing is due.
  if (!(await isModuleEnabled(userId, "medications"))) return NO_MEDICATIONS;
  const { start: todayStart, end: todayEnd } = getUserTodayBounds(now, userTz);
  // The projector + tally read use an exclusive upper bound (`lt`),
  // matching the summary route's window convention. `todayEnd` is the
  // inclusive last millisecond of the real local day, so +1 ms is the next
  // day's start: 23 or 25 hours on a DST day, where a fixed 24 h missed the
  // last hour of the 25-hour day.
  const todayEndExclusive = new Date(todayEnd.getTime() + 1);

  // Projection FIRST so the tally read below sees the freshly minted
  // pending rows. Idempotent — `skipDuplicates` + the
  // `(userId, medicationId, scheduledFor, source)` unique index make a
  // concurrent intake-route hit safe.
  const { slotKeys } = await projectTodayIntakesAndRecompute({
    userId,
    userTz,
    todayStart,
    todayEnd: todayEndExclusive,
  });

  const [medications, todayEvents] = await Promise.all([
    // v1.39.1 (#1033) — a medication with intake tracking off has no
    // place on the doses card: not counted, never the next due dose.
    prisma.medication.findMany({
      where: { userId, active: true, ...TRACKED_INTAKE_WHERE },
      include: DOSE_LEDGER_MEDICATION_INCLUDE,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }),
    prisma.medicationIntakeEvent.findMany({
      where: {
        userId,
        deletedAt: null,
        scheduledFor: { gte: todayStart, lt: todayEndExclusive },
        ...SCHEDULED_DOSE_TODAY_WHERE,
      },
      select: {
        id: true,
        medicationId: true,
        takenAt: true,
        skipped: true,
        autoMissed: true,
        scheduledFor: true,
      },
    }),
  ]);

  const { next: nextDoses, ledgers } = await loadNextDosesWithLedgers({
    userId,
    userTz,
    now,
    medications,
  });
  const medicationById = new Map(medications.map((m) => [m.id, m]));
  const onLedger = (
    rule: typeof isLeftoverPlaceholder,
    e: (typeof todayEvents)[number],
  ) => {
    const medication = medicationById.get(e.medicationId);
    const ledger = ledgers.get(e.medicationId);
    return !!medication && !!ledger && rule(medication, ledger, e);
  };

  // The day's scheduled doses only: an ad-hoc take (stored on its own
  // instant, `scheduledFor = takenAt`, as an extra dose or one before its
  // slot's window) is not one of them, so "1 of 2" for a once-daily
  // medication can no longer happen. A row on a slot of today's schedule
  // counts whatever its stored instants say.
  const slotEvents = todayEvents.filter(
    (e) =>
      !onLedger(isLeftoverPlaceholder, e) &&
      (slotKeys.has(`${e.medicationId}|${e.scheduledFor.toISOString()}`) ||
        e.takenAt === null ||
        e.takenAt.getTime() !== e.scheduledFor.getTime() ||
        onLedger(isTakeOnOwnSlot, e)),
  );
  const takenToday = slotEvents.filter(
    (e) => e.takenAt !== null && !e.skipped,
  ).length;
  const skippedToday = slotEvents.filter((e) => e.skipped).length;

  const dueCandidates: MedsTodayDueCandidate[] = [];
  const pastWindow = new Set<string>();
  for (const m of medications) {
    const dose = nextDoses.get(m.id);
    if (!dose) continue;
    if (dose.pastWindow) pastWindow.add(m.id);
    dueCandidates.push({
      medicationId: m.id,
      medicationName: m.name,
      dueAt: dose.slotInstant.toISOString(),
      overdue: dose.state === "overdue",
      availableFrom: dose.dueAt.toISOString(),
      opensAt: doseWindowOpening(
        m.schedules,
        dose.timeOfDay,
        dose.slotInstant,
        userTz,
      ).toISOString(),
    });
  }
  // An overdue dose first, but one whose window is long over does not hide
  // the doses that are due now.
  const nowIso = now.toISOString();
  const rank = (c: MedsTodayDueCandidate) =>
    pastWindow.has(c.medicationId)
      ? 2
      : c.overdue
        ? 0
        : c.availableFrom <= nowIso
          ? 1
          : 3;
  dueCandidates.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      a.availableFrom.localeCompare(b.availableFrom) ||
      a.dueAt.localeCompare(b.dueAt) ||
      a.medicationId.localeCompare(b.medicationId),
  );
  const next = dueCandidates[0] ?? null;

  return {
    // The one active rule: a course past its end keeps its switch on but is
    // not an active medication.
    activeCount: medications.filter((m) => isMedicationActiveAt(m, now, userTz))
      .length,
    scheduledToday: slotEvents.length,
    takenToday,
    skippedToday,
    scheduledTodayAt: slotEvents
      .map((e) => e.scheduledFor.toISOString())
      .sort(),
    nextDueAt: next?.dueAt ?? null,
    nextDueOverdue: next?.overdue ?? false,
    nextDueMedicationName: next?.medicationName ?? null,
    nextDueMedicationId: next?.medicationId ?? null,
    dueCandidates,
  };
}

/**
 * When the dose at `at` can first be taken on the person's clock, as they
 * set it: the start of the schedule's explicit window for that time of day
 * (a 17:00 dose with a 12:00 to 22:00 window opens at 12:00), else the slot
 * instant itself. The engine's band start reaches an early grace further
 * back, which is right for crediting a take but not what a person reads as
 * the time of their dose.
 */
function doseWindowOpening(
  schedules: readonly WorkerScheduleRow[],
  timeOfDay: string | null,
  at: Date,
  userTz: string,
): Date {
  const wallClock = timeOfDay ?? formatInUserTz(at, userTz, "wall-clock");
  for (const schedule of schedules) {
    const windows = buildCanonicalSchedule(schedule).doseWindows ?? [];
    const entry = windows.find((w) => w.timeOfDay === wallClock);
    if (!entry) continue;
    const [hour, minute] = entry.start.split(":").map(Number);
    const opens = localHmAsUtc(at, userTz, hour, minute);
    return opens.getTime() < at.getTime() ? opens : at;
  }
  return at;
}
