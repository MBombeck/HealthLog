/**
 * Nightly cleanup of open dose rows that repeat a slot another row holds.
 *
 * A scheduled dose has one row, but older write paths and restored data left
 * a second one beside it: the open row the reminder worker minted at 07:00
 * next to the take a phone recorded for the same dose. The open row then
 * reads as a missed dose although the dose was taken.
 *
 * What the pass may do is deliberately narrow: it soft-deletes an OPEN row
 * (no `takenAt`, not skipped) and nothing else. A dose somebody took or
 * deliberately skipped is a record. It is never deleted, moved or merged,
 * whatever the plan was, is now, or which timezone the account is in today;
 * two takes near one slot are two doses. The condition is part of the
 * `where` of the one write in this file (`dropOpenRow`), so it also holds
 * for a dose recorded while the pass runs.
 *
 * The take does not have to be moved onto the slot for the slot to read as
 * taken: the ledger binds a take by its `takenAt`
 * (`scheduling/dose-history.ts`), and only an open row still sitting on the
 * slot keeps it from doing so.
 *
 * Discovery runs at worker boot and on a daily cron tick. It enqueues one job
 * per account that holds an open row close to another row. A slot of the
 * account's current day can come back: the today projector re-creates an open
 * row for a slot no live row sits on, and the first pass after that day
 * removes it for good.
 */
import { afterDoseChange } from "@/lib/medications/after-dose-change";
import { prisma } from "@/lib/db";
import {
  MEDICATION_WINDOW_SELECT,
  medicationWindow,
} from "@/lib/medications/course-window";
import { annotate } from "@/lib/logging/context";
import { getGlobalBoss } from "@/lib/jobs/boss-instance";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { hadRollingPlan } from "@/lib/medications/scheduling/planned-doses";
import { plansOfRows } from "@/lib/medications/scheduling/rolling-plans-load";
import {
  buildMedicationDayBands,
  type AttributeIntakeMedication,
} from "@/lib/medications/scheduling/attribute-intake";
import { ANCHOR_EPSILON_MS } from "@/lib/medications/scheduling/dose-history";
import {
  slotLockKey,
  withSlotLock,
} from "@/lib/medications/scheduling/slot-lock";
import type { ScheduleRevisionLike } from "@/lib/medications/scheduling/schedule-eras";
import type {
  WorkerMedicationRow,
  WorkerScheduleRow,
} from "@/lib/medications/scheduling/worker-helpers";
import { activeAccountSql } from "@/lib/account-deletion/active-account";
import { INTAKE_SLOT_DEDUP_QUEUE } from "@/lib/jobs/intake-slot-dedup-queue";

export interface IntakeSlotDedupPayload {
  userId: string;
  enqueuedAt: string;
}

/** Per-user summary returned by `dedupeUserIntakeSlots` for the job event. */
export interface IntakeSlotDedupSummary {
  /** Open rows soft-deleted because another row holds their slot. */
  rowsSoftDeleted: number;
}

/** The minimal medication+schedule projection the band minter needs. */
type DedupMedication = WorkerMedicationRow & {
  userId: string;
  timezone: string;
  schedules: WorkerScheduleRow[];
  /** Archived eras, so an old take is read against the plan of its day. */
  scheduleRevisions: ScheduleRevisionLike[];
};

interface DedupIntakeRow {
  id: string;
  medicationId: string;
  scheduledFor: Date;
  takenAt: Date | null;
  skipped: boolean;
  /** USER_PIN: the person fixed the attribution by hand; it names no twin. */
  attributionSource: string;
  /** Write origin; the band pass reads API and REMINDER takes only. */
  source: string;
}

/** Nobody answered this dose: the only kind of row the pass may remove. */
function isOpen(row: DedupIntakeRow): boolean {
  return row.takenAt === null && !row.skipped;
}

/**
 * Soft-delete one open row. The conditions sit in the write and the slot is
 * locked against the take and skip paths, so a dose recorded since the rows
 * were read is left alone. Answers whether the row went.
 */
async function dropOpenRow(
  userId: string,
  open: DedupIntakeRow,
): Promise<boolean> {
  const key = slotLockKey({
    userId,
    medicationId: open.medicationId,
    slot: open.scheduledFor,
  });
  const { count } = await withSlotLock(prisma, key, (tx) =>
    tx.medicationIntakeEvent.updateMany({
      where: {
        id: open.id,
        userId,
        deletedAt: null,
        takenAt: null,
        skipped: false,
      },
      data: { deletedAt: new Date(), syncVersion: { increment: 1 } },
    }),
  );
  return count > 0;
}

/**
 * Remove one account's open rows whose slot another row already holds.
 *
 * Two ways a row holds the slot of an open one: a take whose window (of the
 * plan in force when it was taken) is that slot's (`openRowsServedByTakes`),
 * or an answered row within a minute of it (`openRowsBesideAnswers`).
 */
export async function dedupeUserIntakeSlots(
  userId: string,
): Promise<IntakeSlotDedupSummary> {
  const summary: IntakeSlotDedupSummary = { rowsSoftDeleted: 0 };

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { timezone: true },
  });
  const userTz = user?.timezone || DEFAULT_TIMEZONE;

  const medications = (await prisma.medication.findMany({
    where: { userId },
    select: {
      id: true,
      userId: true,
      ...MEDICATION_WINDOW_SELECT,
      oneShot: true,
      createdAt: true,
      schedules: {
        select: {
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
          // The per-dose windows the write path and the ledger read too.
          doseWindows: true,
        },
      },
      // Archived eras: an old take is read against the plan that was live
      // when it was taken, not today's times.
      scheduleRevisions: {
        orderBy: [{ validFrom: "asc" }, { id: "asc" }],
        select: {
          id: true,
          validFrom: true,
          validUntil: true,
          payload: true,
          supersededByRevisionId: true,
        },
      },
    },
  })) as unknown as Array<DedupMedication & { timezone?: string }>;

  // One ordered read for the user's whole medication set, grouped in memory
  // by `medicationId`, rather than a `findFirst` and a `findMany` per
  // medication (2N round-trips). The per-med `lastIntakeAt` comes from the
  // same rows. The order ends on the id, so each slice holds its rows in
  // slot order, the same on every run.
  const medIds = medications
    .filter((m) => m.schedules.length > 0)
    .map((m) => m.id);

  const rowsByMedication = new Map<string, DedupIntakeRow[]>();
  const lastIntakeAtByMedication = new Map<string, Date | null>();
  if (medIds.length > 0) {
    const allRows = (await prisma.medicationIntakeEvent.findMany({
      where: { userId, medicationId: { in: medIds }, deletedAt: null },
      select: {
        id: true,
        medicationId: true,
        scheduledFor: true,
        takenAt: true,
        skipped: true,
        attributionSource: true,
        source: true,
      },
      // `medicationId` first so the per-med slices are contiguous, then the
      // `scheduledFor asc` the loop relies on.
      orderBy: [
        { medicationId: "asc" },
        { scheduledFor: "asc" },
        { id: "asc" },
      ],
    })) as DedupIntakeRow[];

    for (const row of allRows) {
      const list = rowsByMedication.get(row.medicationId);
      if (list) {
        list.push(row);
      } else {
        rowsByMedication.set(row.medicationId, [row]);
      }
      // Latest non-tombstoned takenAt per medication — the same value the
      // per-med `findFirst({ takenAt: { not: null }, orderBy: desc })`
      // returned. Only rolling schedules consult it.
      if (row.takenAt !== null) {
        const prev = lastIntakeAtByMedication.get(row.medicationId) ?? null;
        if (prev === null || row.takenAt.getTime() > prev.getTime()) {
          lastIntakeAtByMedication.set(row.medicationId, row.takenAt);
        }
      }
    }
  }

  for (const med of medications) {
    if (med.schedules.length === 0) continue;

    const lastIntakeAt = lastIntakeAtByMedication.get(med.id) ?? null;
    const rows = rowsByMedication.get(med.id) ?? [];

    if (rows.length < 2) continue;

    const repeats = new Set([
      ...openRowsBesideAnswers(rows),
      ...openRowsServedByTakes({ med, rows, userTz, lastIntakeAt }),
    ]);
    for (const open of repeats) {
      if (await dropOpenRow(userId, open)) summary.rowsSoftDeleted += 1;
    }
  }

  // Process-local like every server cache: in the single-container deploy the
  // worker shares the web process; a split worker falls back to the TTL.
  if (summary.rowsSoftDeleted > 0) {
    afterDoseChange({ userId, scope: "intakes" });
  }

  annotate({
    action: {
      name: "medication.intake.slot_dedup",
      details: {
        user_id: userId,
        rows_soft_deleted: summary.rowsSoftDeleted,
      },
    },
  });

  return summary;
}

/**
 * Open rows within a minute of a row somebody answered: the drift between a
 * phone's clock and the server's slot time. A minute is what the ledger reads
 * as one slot. A pinned row names no twin: a take the person released from
 * its slot leaves that slot open on purpose.
 */
function openRowsBesideAnswers(rows: DedupIntakeRow[]): DedupIntakeRow[] {
  const answered = rows.filter(
    (r) => !isOpen(r) && r.attributionSource !== "USER_PIN",
  );
  return rows.filter(
    (open) =>
      isOpen(open) &&
      answered.some(
        (r) =>
          Math.abs(r.scheduledFor.getTime() - open.scheduledFor.getTime()) <=
          ANCHOR_EPSILON_MS,
      ),
  );
}

/** Further than any dose window reaches. */
const OPEN_ROW_REACH_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Open rows whose dose was taken and stored on its own instant.
 *
 * External ingest and the Telegram webhook used to store a take as
 * `scheduledFor = takenAt` and leave the 09:00 row of the same dose open, so
 * the ledger showed an extra take and a missed slot for one real dose.
 *
 * Deliberately conservative; the open row counts as served ONLY when:
 *   - the take is ad-hoc shaped (`scheduledFor === takenAt`, not skipped),
 *     source API or REMINDER, and not USER_PIN;
 *   - exactly ONE minted band contains the takenAt (a zero- or
 *     ambiguous-match take is left alone);
 *   - the band's anchor carries a live row and that row is open (a cron
 *     auto-miss flag is no answer: the take proves the miss wrong);
 *   - the take is not one of a plan counted from the last dose beside another:
 *     that plan has no open band here, so the one found is the other plan's.
 */
function openRowsServedByTakes(input: {
  med: DedupMedication;
  rows: DedupIntakeRow[];
  userTz: string;
  lastIntakeAt: Date | null;
}): DedupIntakeRow[] {
  const { med, rows, userTz, lastIntakeAt } = input;

  const isRolling = hadRollingPlan(med);
  // Only a take near an open row can serve it, and reading the plans as they
  // stood before a take walks the whole history.
  const open = rows.filter(isOpen).map((r) => r.scheduledFor.getTime());
  const nearOpen = (t: number) =>
    open.some((at) => Math.abs(at - t) <= OPEN_ROW_REACH_MS);
  const adhocTakes = rows.filter(
    (r) =>
      r.takenAt !== null &&
      nearOpen(r.takenAt.getTime()) &&
      !r.skipped &&
      r.scheduledFor.getTime() === r.takenAt.getTime() &&
      r.attributionSource !== "USER_PIN" &&
      (r.source === "API" || r.source === "REMINDER"),
  );
  const medication: AttributeIntakeMedication = {
    id: med.id,
    ...medicationWindow(med),
    oneShot: med.oneShot,
    createdAt: med.createdAt,
    schedules: med.schedules,
    scheduleRevisions: med.scheduleRevisions ?? [],
  };

  const ofRollingPlan = new Set(
    adhocTakes.length === 0
      ? []
      : [...(plansOfRows(medication, userTz, rows)?.values() ?? [])].flatMap(
          (plan) => plan.takes.map((take) => take.getTime()),
        ),
  );

  const served: DedupIntakeRow[] = [];
  for (const adhoc of adhocTakes) {
    try {
      const takenAt = adhoc.takenAt as Date;
      if (ofRollingPlan.has(takenAt.getTime())) continue;
      // Rolling cadences anchor their retrospective grid AT each intake;
      // build the instants from the rows already in memory, EXCLUDING the
      // candidate itself (its own ad-hoc anchor must not mint the band it
      // is judged against).
      const intakeInstants = isRolling
        ? rows
            .filter(
              (r) =>
                r.id !== adhoc.id &&
                r.takenAt !== null &&
                !r.skipped &&
                r.takenAt.getTime() <= takenAt.getTime(),
            )
            .map((r) => r.takenAt as Date)
            .sort((a, b) => a.getTime() - b.getTime())
        : undefined;

      const { bands, hasExpectedSlots } = buildMedicationDayBands({
        medication: {
          ...medication,
          // The plans as they stood before this take, like the instants.
          rollingPlans: plansOfRows(
            medication,
            userTz,
            rows.filter((r) => r.id !== adhoc.id),
            { until: takenAt },
          ),
        },
        userTz,
        around: takenAt,
        lastIntakeAt,
        intakeInstants,
        now: takenAt,
      });
      if (!hasExpectedSlots) continue;

      const t = takenAt.getTime();
      // The lower bound honours the bounded early grace (`earlyStart`):
      // an explicit window that starts AT the dose time ("09:00-10:00")
      // must still claim an 08:42 take, the same reach the write-path
      // attribution credits. Bands without the field keep the strict
      // on-time start.
      const matching = bands.filter(
        (b) =>
          t >= (b.earlyStart ?? b.onTimeStart).getTime() &&
          t <= b.overdueEnd.getTime(),
      );
      if (matching.length !== 1) continue; // zero or ambiguous: leave alone.
      const anchorMs = matching[0].at.getTime();

      const onAnchor = rows.filter(
        (r) => r.id !== adhoc.id && r.scheduledFor.getTime() === anchorMs,
      );
      if (onAnchor.length === 1 && isOpen(onAnchor[0]))
        served.push(onAnchor[0]);
    } catch (err) {
      annotate({
        meta: {
          intake_slot_dedup_bands_failed: true,
          intake_slot_dedup_medication: med.id,
          intake_slot_dedup_error:
            err instanceof Error ? err.message : String(err),
        },
      });
    }
  }
  return served;
}

/**
 * Discovery pass, at worker boot and on the daily cron tick (the cron payload
 * omits `userId`; the worker handler dispatches here). Finds every account
 * with an open row close to another row of the same medication and enqueues
 * one job for it. The query is a cheap over-approximation: the per-user pass
 * re-checks each pair, so a false positive costs an idle job.
 *
 * Best-effort: errors are returned through the result value so the
 * worker boot never fails because of a dedup miss.
 */
export async function enqueueBootTimeIntakeSlotDedup(): Promise<{
  enqueued: number;
  skipped: number;
  error: string | null;
}> {
  const boss = getGlobalBoss();
  if (!boss) {
    return { enqueued: 0, skipped: 0, error: null };
  }

  try {
    // `b` is the open row, `a` the row that may hold its slot: either
    // answered within a minute of it, or a take stored on its own instant,
    // which can sit up to the widest band reach away (weekly on-time 1d +
    // overdue 4d; 475200 s adds half a day of slack).
    const users = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT DISTINCT a."user_id" AS id
      FROM "medication_intake_events" a
      JOIN "medication_intake_events" b
        ON a."user_id"       = b."user_id"
       AND a."medication_id" = b."medication_id"
       AND a."id"           <> b."id"
       AND a."deleted_at"    IS NULL
       AND b."deleted_at"    IS NULL
       AND b."taken_at"      IS NULL
       AND b."skipped"       = false
       AND a."attribution_source" <> 'USER_PIN'
       AND (
         (
           (a."taken_at" IS NOT NULL OR a."skipped")
           AND abs(extract(epoch FROM (a."scheduled_for" - b."scheduled_for"))) * 1000 <= ${ANCHOR_EPSILON_MS}
         )
         OR (
           a."taken_at" IS NOT NULL
           AND a."scheduled_for" = a."taken_at"
           AND a."skipped" = false
           AND a."source" IN ('API', 'REMINDER')
           AND abs(extract(epoch FROM (a."scheduled_for" - b."scheduled_for"))) <= 475200
         )
       )
      WHERE ${activeAccountSql('a."user_id"')}
    `;

    if (users.length === 0) {
      return { enqueued: 0, skipped: 0, error: null };
    }

    let enqueued = 0;
    let skipped = 0;
    for (const { id } of users) {
      const payload: IntakeSlotDedupPayload = {
        userId: id,
        enqueuedAt: new Date().toISOString(),
      };
      const jobId = await boss.send(INTAKE_SLOT_DEDUP_QUEUE, payload, {
        retryLimit: 3,
        retryDelay: 60,
        retryBackoff: true,
        singletonKey: `intake-slot-dedup|${id}`,
      });
      if (jobId) {
        enqueued += 1;
      } else {
        skipped += 1;
      }
    }
    return { enqueued, skipped, error: null };
  } catch (err) {
    return {
      enqueued: 0,
      skipped: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
