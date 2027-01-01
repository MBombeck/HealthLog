/**
 * Shared today-window intake projector for the two routes that both
 * need to backfill `MedicationIntakeEvent` rows for daily schedules
 * before reading them:
 *
 *   - `/api/medications/intake?scope=today` (web + iOS Erfassen sheet)
 *   - `/api/dashboard/summary`              (iOS Dashboard tile)
 *
 * and for the server's own consumers ahead of any read
 * ({@link projectUpcomingIntakes}, the Live Activity pass).
 *
 * Pre-v1.4.41 both routes carried their own copy of the projection +
 * idempotent `createMany` + per-`(med, day)` compliance recompute. The
 * two implementations grew apart twice; this helper folds them into
 * one tested location so future changes (new IntakeSource literal,
 * new schedule cadence, audit metadata) only have to land once.
 *
 * The helper is intentionally side-effect-only:
 *   1. Projects the active schedules through the canonical recurrence
 *      engine (`occurrencesBetween`), its instants unchanged.
 *   2. Reads existing rows in the today-window.
 *   3. Inserts the missing rows (`skipDuplicates: true` for the
 *      `(userId, medicationId, scheduledFor, source)` unique index).
 *
 * The caller owns its own typed re-read of `MedicationIntakeEvent`
 * afterwards — the two routes return different projections of those
 * rows, so the helper stays read-shape-neutral.
 *
 * Returns the counts so the caller can surface them on `annotate(...)`.
 */
import { prisma } from "@/lib/db";
import { pendingDeletionOf } from "@/lib/account-deletion/pending";
import { isModuleEnabled } from "@/lib/modules/gate";
import { MEDICATION_WINDOW_SELECT } from "@/lib/medications/course-window";
import {
  forgetSharedMinutes,
  planFactOf,
} from "@/lib/medications/scheduling/plan-line";
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
} from "@/lib/medications/scheduling/worker-helpers";
import { getUserTodayBounds } from "@/lib/tz/local-day";
import { TRACKED_INTAKE_WHERE } from "@/lib/medications/intake-tracking";
import { pauseTookSlot } from "@/lib/medications/scheduling/pause-eras";
import { loadRollingPlans } from "@/lib/medications/scheduling/rolling-plans-load";
import { loadRollingAnchors } from "@/lib/medications/scheduling/rolling-anchor";
import { occurrencesBetween } from "@/lib/medications/scheduling/recurrence";
import { predatesMedication } from "@/lib/medications/scheduling/live-era";
import { removalOfSlots } from "@/lib/medications/scheduling/removed-doses";
import {
  segmentRangeIntoEras,
  slotsOfEra,
} from "@/lib/medications/scheduling/schedule-eras";

export interface ProjectTodayIntakesResult {
  projected: number;
  backfilled: number;
  /**
   * Today's scheduled slots as `medicationId|ISO instant`, so a counting
   * reader can tell a slot row from an ad-hoc one.
   */
  slotKeys: Set<string>;
}

interface ProjectTodayInput {
  userId: string;
  userTz: string;
  /** Start of one local day. */
  todayStart: Date;
  /** End of the same local day, exclusive. */
  todayEnd: Date;
  /** Project only the slots up to this instant. Absent: the whole day. */
  until?: Date;
}

/**
 * Projections in flight, by user and day. An app start reads the dashboard
 * summary and the today list in the same instant, and both project the same
 * day: the second caller joins the first one's projection instead of running
 * the same reads and the same idempotent insert again. Only while it runs;
 * nothing is kept once it settles, so the next read projects afresh.
 */
const inFlight = new Map<string, Promise<ProjectTodayIntakesResult>>();

export function projectTodayIntakesAndRecompute(
  input: ProjectTodayInput,
): Promise<ProjectTodayIntakesResult> {
  const key = [
    input.userId,
    input.userTz,
    input.todayStart.toISOString(),
    input.todayEnd.toISOString(),
    input.until?.toISOString() ?? "",
  ].join("|");
  const running = inFlight.get(key);
  if (running) return running;
  const run = projectToday(input).finally(() => inFlight.delete(key));
  inFlight.set(key, run);
  return run;
}

interface ExpectedSlot {
  medicationId: string;
  scheduledFor: Date;
}

/**
 * The slots the schedules in force expect from `todayStart` to `todayEnd`,
 * without writing anything: of every medication, or of `medicationId` alone.
 */
export async function expectedSlots(
  input: ProjectTodayInput & { medicationId?: string },
): Promise<ExpectedSlot[]> {
  const { userId, userTz, todayStart, todayEnd, until, medicationId } = input;
  const now = new Date();

  // With the Medications module off no dose is expected, whoever asks. The
  // dashboard is a second caller beside the reminder worker, and used to mint
  // the day's doses, which the hourly pass then stamped as missed.
  if (!(await isModuleEnabled(userId, "medications"))) {
    return [];
  }

  // v1.39.1 (#1033) — a medication with intake tracking off keeps its
  // schedule rows as a record; nothing is projected from them.
  const activeMedications = await prisma.medication.findMany({
    where: {
      userId,
      active: true,
      ...TRACKED_INTAKE_WHERE,
      ...(medicationId !== undefined && { id: medicationId }),
    },
    select: {
      id: true,
      ...MEDICATION_WINDOW_SELECT,
      oneShot: true,
      createdAt: true,
      // Each slot comes from the plan in force at its time. Turning tracking
      // back on at 15:00 therefore never puts a dose from earlier that day on
      // the card, and one still open when the plan was changed stays there.
      scheduleRevisions: {
        where: { supersededByRevisionId: null },
        orderBy: [{ validFrom: "asc" }, { id: "asc" }],
        select: { id: true, validFrom: true, validUntil: true, payload: true },
      },
      // Nor one that fell into a pause: the ledger expects nothing there.
      pauseEras: { select: { pausedAt: true, resumedAt: true } },
      schedules: {
        select: {
          id: true,
          medicationId: true,
          windowStart: true,
          windowEnd: true,
          daysOfWeek: true,
          timesOfDay: true,
          reminderGraceMinutes: true,
          rrule: true,
          rollingIntervalDays: true,
          // v1.7.0 — PRN short-circuits to zero slots and CYCLIC gates the
          // inner cadence by an on/off-week phase; both decisions live in
          // the canonical engine, so the projector must select the new
          // columns or every PRN / CYCLIC schedule would project as a
          // plain SCHEDULED row.
          scheduleType: true,
          cyclicOnWeeks: true,
          cyclicOffWeeks: true,
          lineId: true,
        },
      },
    },
  });

  const projected: ExpectedSlot[] = [];
  const ofMedication = (id: string) =>
    projected.filter((p) => p.medicationId === id).map((p) => p.scheduledFor);

  // Rolling cadence anchors off the last logged intake, scoped to
  // `takenAt IS NOT NULL`: byte-identical to the reminder worker's baseline
  // (`reminder-worker.ts`), so projector and worker resolve the same next-due
  // instant and never mint divergent `(med, scheduledFor)` rows. One grouped
  // read for every rolling medication, not one per medication.
  const rollingIds = activeMedications
    .filter((med) => med.schedules.some((s) => s.rollingIntervalDays !== null))
    .map((med) => med.id);
  const lastIntakes =
    rollingIds.length === 0
      ? []
      : await prisma.medicationIntakeEvent.groupBy({
          by: ["medicationId"],
          // v1.7.0 sync — a tombstoned intake is no longer a taken dose, so
          // it must not anchor the rolling-interval next-due computation.
          where: {
            userId,
            medicationId: { in: rollingIds },
            deletedAt: null,
            takenAt: { not: null },
          },
          _max: { takenAt: true },
        });
  const lastIntakeByMedication = new Map(
    lastIntakes.map((row) => [row.medicationId, row._max.takenAt]),
  );

  // Past the doses skipped since, like the ledger and the reminder worker.
  const rollingAnchorOf = await loadRollingAnchors(prisma, {
    userId,
    userTz,
    medications: activeMedications,
    lastIntakeAt: (id) => lastIntakeByMedication.get(id) ?? null,
  });

  const plans = await loadRollingPlans(prisma, {
    userId,
    userTz,
    medications: activeMedications,
  });

  for (const med of activeMedications) {
    if (med.schedules.length === 0) continue;
    const lastIntakeAt = rollingAnchorOf(med.id);

    const ctx = buildRecurrenceContext({
      medication: { ...med, rollingPlans: plans.get(med.id) },
      userTz,
      lastIntakeAt,
    });

    const schedules = med.schedules.map(buildCanonicalSchedule);
    const removalOf = removalOfSlots({
      schedules,
      revisions: med.scheduleRevisions,
      oneShot: med.oneShot,
      timeZone: userTz,
    });
    const plansInForce = segmentRangeIntoEras(
      { from: todayStart, to: new Date(todayEnd.getTime() - 1) },
      med.scheduleRevisions,
      schedules,
      { oneShot: med.oneShot },
    ).flatMap((era) =>
      era.schedules
        // The open dose of a plan counted from the last one is the live one's.
        .filter((s) => era.live || !s.rollingIntervalDays)
        .map((schedule) => ({ era, schedule })),
    );
    for (const { era, schedule } of plansInForce) {
      const rolling = schedule.rollingIntervalDays !== null;
      // The slots come from the engine as they are, never rebuilt from the
      // schedule's times: a rebuilt time landed an hour off on the day the
      // clocks change, and put Monday's midnight dose on Sunday.
      const slots = rolling
        ? // Due before a change earlier today it is open all the same.
          occurrencesBetween(schedule, todayStart, era.to, ctx)
        : slotsOfEra(era, schedule, ({ from, to }) =>
            occurrencesBetween(schedule, from, to, ctx),
          );
      for (const { at: scheduledFor } of slots) {
        if (until && scheduledFor > until) continue;
        if (removalOf({ scheduleId: schedule.id, at: scheduledFor })) continue;
        if (predatesMedication(scheduledFor, med, rolling)) continue;
        if (
          pauseTookSlot(scheduledFor, med, { rolling, timeZone: userTz, now })
        ) {
          continue;
        }
        projected.push({ medicationId: med.id, scheduledFor });
      }
    }
    forgetSharedMinutes(ofMedication(med.id));
  }

  return projected;
}

async function projectToday(
  input: ProjectTodayInput,
): Promise<ProjectTodayIntakesResult> {
  const { userId, todayStart, todayEnd } = input;
  const projected = await expectedSlots(input);
  const slotKeys = new Set(
    projected.map((p) => `${p.medicationId}|${p.scheduledFor.toISOString()}`),
  );
  if (projected.length === 0) {
    return { projected: 0, backfilled: 0, slotKeys };
  }

  const existing = await prisma.medicationIntakeEvent.findMany({
    where: {
      userId,
      scheduledFor: { gte: todayStart, lt: todayEnd },
      // Only a live row occupies a slot. An undone dose leaves a tombstone,
      // and the slot it held is open again: it must come back as pending,
      // or the today list and the dashboard count drop a dose that is still
      // due. The unique index covers live rows only since migration 0121
      // (since 0515 `medication_intake_events_user_med_slot_live_key`), so a
      // fresh REMINDER row beside a tombstone cannot collide.
      deletedAt: null,
    },
    select: { medicationId: true, scheduledFor: true },
  });
  const existingKey = new Set(
    existing.map((e) => `${e.medicationId}|${e.scheduledFor.toISOString()}`),
  );
  const missing = projected.filter(
    (p) =>
      !existingKey.has(`${p.medicationId}|${p.scheduledFor.toISOString()}`),
  );

  if (missing.length === 0) {
    return { projected: projected.length, backfilled: 0, slotKeys };
  }

  await prisma.medicationIntakeEvent.createMany({
    data: missing.map((m) => ({
      userId,
      medicationId: m.medicationId,
      scheduledFor: m.scheduledFor,
      takenAt: null,
      skipped: false,
      // `REMINDER` is the same source the reminder worker uses to mint
      // RED-phase rows — semantically "the server projected this slot
      // before the user logged anything". The `IntakeSource` enum has
      // no separate `SCHEDULER` literal; reusing REMINDER keeps the
      // doctor-report + analytics filters byte-stable.
      source: "REMINDER",
      ...planFactOf(m.scheduledFor),
    })),
    // Paired with the schema-level @@unique([userId, medicationId,
    // scheduledFor, source]). A concurrent dashboard-summary + intake
    // route hit can race a duplicate row in between the existence
    // probe and createMany; the flag tells Postgres to swallow the
    // rejected rows so the request still returns 2xx. The unique
    // constraint is the structural backstop; this is the
    // defense-in-depth.
    skipDuplicates: true,
  });

  return { projected: projected.length, backfilled: missing.length, slotKeys };
}

/**
 * Put in place the rows of every dose a server-side consumer may act on
 * before anyone reads the day: today's slots, and the next day's up to
 * `now + aheadMs` once that reaches past local midnight. A consumer that
 * starts something for a dose ahead of its time (the Live Activity pass, two
 * hours ahead) needs the row to exist whether or not the person opened the
 * list that day, and a dose just after midnight must not wait for midnight.
 *
 * The same projection as the today read, so both mint the same rows and
 * neither duplicates the other. Idempotent; bounded to two local days.
 * Nothing for an account pending deletion (its record is frozen).
 */
export async function projectUpcomingIntakes(input: {
  userId: string;
  userTz: string;
  now: Date;
  aheadMs: number;
}): Promise<void> {
  const { userId, userTz, now } = input;
  if (await pendingDeletionOf(userId)) return;
  const until = new Date(now.getTime() + input.aheadMs);
  const today = getUserTodayBounds(now, userTz);
  const todayEnd = new Date(today.end.getTime() + 1);
  await projectTodayIntakesAndRecompute({
    userId,
    userTz,
    todayStart: today.start,
    todayEnd,
  });
  if (until < todayEnd) return;
  const next = getUserTodayBounds(todayEnd, userTz);
  await projectTodayIntakesAndRecompute({
    userId,
    userTz,
    todayStart: next.start,
    todayEnd: new Date(next.end.getTime() + 1),
    until,
  });
}
