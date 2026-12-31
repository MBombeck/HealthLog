/**
 * The full compliance computation for one medication, shared by
 * `GET /api/medications/[id]/compliance` (detail page, full payload incl.
 * the 90-day heatmap) and `GET /api/medications/compliance` (the batched
 * card read). Lifted out of the per-id route so the server cache can wrap
 * one canonical builder from both entry points: ONE bounded intake-event
 * read (only the columns the math consumes, floored at the 366-day fetch
 * window) feeds ONE shared band-expansion pass
 * (`buildMedicationComplianceBundle`) that serves the 7-/30-day blocks,
 * the cadence-scaled display rows AND the 90-day heatmap.
 */
import { prisma } from "@/lib/db";
import type { ComplianceEvent } from "@/lib/medications/adherence";
import {
  buildComplianceMedicationContext,
  buildMedicationComplianceBundle,
  expectsDoses,
  lastNonSkippedTakenAt,
  COMPLIANCE_EVENT_SELECT,
  COMPLIANCE_REPORT_DAYS,
  type ComplianceDisplay,
  type ComplianceReportDays,
  type ComplianceResult,
  type DailyComplianceEntry,
  type MedicationPauseEraLike,
} from "@/lib/analytics/compliance";
import type { DoseHistoryRow } from "@/lib/medications/scheduling/dose-history";
import {
  slotDoseOf,
  slotDosesAt,
  type SlotDoseMedication,
} from "@/lib/medications/scheduling/slot-dose";
import { withRollingTakes } from "@/lib/medications/rolling-takes";
import type { SlotDose } from "@/lib/medications/slot-dose-text";
import { getUserTodayBounds } from "@/lib/tz/local-day";
import { userDayKey } from "@/lib/tz/format";
import { dayCellKey, type DayCellKey } from "@/lib/cache/server-cache";
import { isRecordOnly } from "@/lib/medications/intake-tracking";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Lower bound for the intake-event read. The widest window any served
 * block needs is the 365-day display rung; one extra day absorbs the
 * inclusive-boundary edge so the ledger's own 365-day clamp never sits
 * on a half-fetched day.
 */
const EVENT_FETCH_WINDOW_DAYS = 366;

/** The display block with the amount of its open dose (`slot-dose.ts`). */
type ComplianceDisplayWire = Omit<ComplianceDisplay, "currentDose"> & {
  currentDose: ComplianceDisplay["currentDose"] & { slotDose: SlotDose | null };
};

async function withSlotDose(
  display: ComplianceDisplay,
  medication: SlotDoseMedication,
  userId: string,
  userTz: string,
  now: Date,
): Promise<ComplianceDisplayWire> {
  const { currentDose } = display;
  const at = currentDose.targetAt;
  const { start } = getUserTodayBounds(now, userTz);
  if (!at) {
    return { ...display, currentDose: { ...currentDose, slotDose: null } };
  }
  const [withTakes] = await withRollingTakes(prisma, userId, [medication], {
    since: at,
    userTz,
  });
  const slotDose = slotDoseOf(
    slotDosesAt(withTakes ?? medication, userTz, [at]),
    { state: currentDose.state, at },
    start,
  );
  return { ...display, currentDose: { ...currentDose, slotDose } };
}

/** The cached response body (the exact public wire shape). */
export interface CompliancePayload {
  /**
   * False only when adherence is not meaningful for this medication.
   * Today that means a scheduled (non-PRN) medication with no local schedule,
   * such as an Apple Health mirror whose cadence remains source-owned, and
   * (v1.39.1, #1033) a medication whose intake tracking is switched off.
   */
  applicable: boolean;
  notApplicableReason: "NO_LOCAL_SCHEDULE" | "INTAKE_NOT_TRACKED" | null;
  compliance7: ComplianceResult;
  compliance30: ComplianceResult;
  dailyCompliance: Record<string, DailyComplianceEntry>;
  complianceDisplay: ComplianceDisplayWire | null;
  /**
   * The report windows the batched read serves on `?days=N`. Cached with the
   * rest of the cell so a report read costs no second ledger pass; NOT on the
   * per-medication wire, which keeps its published shape.
   */
  reportWindows: Record<ComplianceReportDays, ComplianceResult>;
}

/** The cached payload minus the fields only the batched read serves. */
export type CompliancePayloadWire = Omit<CompliancePayload, "reportWindows">;

/**
 * Legacy-compatible placeholder for a medication whose adherence percentage
 * is explicitly not applicable.
 *
 * Released iOS 1.0.3 requires `compliance7` and `compliance30` to decode as
 * non-null `ComplianceWindowResult` objects. Keep those fields structurally
 * present while `applicable=false` remains the authoritative semantic signal
 * for clients that understand the newer contract. All-zero values avoid
 * reviving the old vacuous 100% result.
 */
const NOT_APPLICABLE_LEGACY_COMPLIANCE: ComplianceResult = {
  totalExpected: 0,
  taken: 0,
  skipped: 0,
  missed: 0,
  rate: 0,
  scored: false,
  streak: 0,
};

const NOT_APPLICABLE_REPORT_WINDOWS = Object.fromEntries(
  COMPLIANCE_REPORT_DAYS.map((days) => [
    days,
    NOT_APPLICABLE_LEGACY_COMPLIANCE,
  ]),
) as Record<ComplianceReportDays, ComplianceResult>;

/** The medication slice the payload builder consumes. */
export interface ComplianceMedicationInput extends SlotDoseMedication {
  asNeeded: boolean;
  /** v1.39.1 (#1033) — intake tracking off: no adherence, heatmap empty. */
  trackIntake: boolean;
  schedules: Array<
    SlotDoseMedication["schedules"][number] &
      Parameters<typeof buildMedicationComplianceBundle>[1][number]
  >;
  /** v1.16.3 — archived schedule eras for era-aware compliance. */
  scheduleRevisions?: Parameters<
    typeof buildComplianceMedicationContext
  >[0]["scheduleRevisions"];
  active: boolean;
  pausedAt: Date | null;
  /** v1.25 — pause eras so paused days drop out of the denominator. */
  pauseEras: MedicationPauseEraLike[];
}

/**
 * One canonical cache key per `(user, medication, timezone)` cell. The
 * key carries the timezone the payload was bucketed in: day keys, the
 * heatmap, and the overdue cut all derive from `userTz`, so a timezone
 * change must miss the old entry instead of serving day buckets computed
 * for the previous zone until the TTL lapses. The `${userId}|` prefix is
 * what `invalidateUserMedications` sweeps.
 */
export function complianceCacheKey(
  userId: string,
  medicationId: string,
  userTz: string,
  now: Date = new Date(),
): DayCellKey {
  return dayCellKey(
    `${userId}|${medicationId}|compliance|${userTz}`,
    userTz,
    now,
  );
}

/**
 * v1.15.18 — fold one dose-history ledger row into a per-day heatmap entry.
 *
 * Slot rows contribute to `expected` / `expectedCount` (the day's due-slot
 * count): a taken slot adds to `taken` and its timing bucket; a missed slot
 * stays uncounted in `taken`; a skipped slot lands in `skipped`; an upcoming
 * slot is still due but not yet acted on. An ad-hoc row with a taken time is
 * a real off-schedule take — it counts as `taken` AND adds its own `expected`
 * slot (so the heatmap's `missed = expected − taken − skipped` math stays
 * non-negative) and reads on-time (a logged dose colours green). An ad-hoc row
 * without a taken time is an orphaned skip or auto-miss on an instant that is
 * no slot of the schedule: it records no dose, so it never counts as taken. A
 * skip still reads as skipped; an orphaned auto-miss has no slot to have
 * missed and counts nothing, as it does in the rate.
 */
function bucketLedgerRow(
  entry: DailyComplianceEntry,
  row: DoseHistoryRow,
): void {
  switch (row.status) {
    case "taken_on_time":
      entry.expected++;
      entry.expectedCount++;
      entry.taken++;
      entry.onTime++;
      break;
    case "taken_late":
      entry.expected++;
      entry.expectedCount++;
      entry.taken++;
      entry.late++;
      break;
    case "missed":
      entry.expected++;
      entry.expectedCount++;
      break;
    case "skipped":
      entry.expected++;
      entry.expectedCount++;
      entry.skipped++;
      break;
    case "upcoming":
      // A future / still-takeable slot is due but not yet acted on. It counts
      // toward the day's expected/due grid but not toward taken or missed.
      entry.expected++;
      entry.expectedCount++;
      break;
    case "ad_hoc":
      if (row.intake?.takenAt) {
        // An off-schedule take: a real taken dose with no scheduled slot.
        // Count it as taken + its own expected slot so the heatmap missed
        // math holds.
        entry.expected++;
        entry.expectedCount++;
        entry.taken++;
        entry.onTime++;
      } else if (row.intake?.skipped) {
        entry.expected++;
        entry.expectedCount++;
        entry.skipped++;
      }
      break;
  }
}

/** Reads one medication's intake rows anchored at or after `from`. */
export type ComplianceEventReader = (
  medicationId: string,
  from: Date,
) => Promise<ComplianceEvent[]>;

/**
 * The 366-day intake read of every medication one request builds a payload
 * for, as ONE query: each cold cell asks for its medication, the reads that
 * arrive in the same tick go out together, and every cell gets its own rows
 * back (newest first, as the single read returns them). The summary route
 * used to read each cold cell's rows on its own, three at a time.
 */
export function batchedComplianceEvents(userId: string): ComplianceEventReader {
  let pending: Array<{
    medicationId: string;
    from: Date;
    resolve: (rows: ComplianceEvent[]) => void;
    reject: (err: unknown) => void;
  }> = [];
  const flush = async () => {
    const batch = pending;
    pending = [];
    try {
      const from = new Date(Math.min(...batch.map((b) => b.from.getTime())));
      const rows = await prisma.medicationIntakeEvent.findMany({
        where: {
          medicationId: { in: [...new Set(batch.map((b) => b.medicationId))] },
          userId,
          deletedAt: null,
          scheduledFor: { gte: from },
        },
        orderBy: [{ scheduledFor: "desc" }, { id: "desc" }],
        select: COMPLIANCE_EVENT_SELECT,
      });
      for (const b of batch) {
        b.resolve(
          rows.filter(
            (r) =>
              r.medicationId === b.medicationId && r.scheduledFor >= b.from,
          ),
        );
      }
    } catch (err) {
      for (const b of batch) b.reject(err);
    }
  };
  return (medicationId, from) =>
    new Promise((resolve, reject) => {
      if (pending.length === 0) setImmediate(() => void flush());
      pending.push({ medicationId, from, resolve, reject });
    });
}

/** One medication's rows, read on their own (the single-medication route). */
const singleComplianceEvents =
  (userId: string): ComplianceEventReader =>
  (medicationId, from) =>
    prisma.medicationIntakeEvent.findMany({
      where: {
        medicationId,
        userId,
        deletedAt: null,
        scheduledFor: { gte: from },
      },
      orderBy: [{ scheduledFor: "desc" }, { id: "desc" }],
      select: COMPLIANCE_EVENT_SELECT,
    });

export async function buildCompliancePayload(
  medication: ComplianceMedicationInput,
  userId: string,
  userTz: string,
  readEvents: ComplianceEventReader = singleComplianceEvents(userId),
): Promise<CompliancePayload> {
  // A scheduled medication with ZERO local schedules has no local expected
  // dose grid. This is a real shape for Apple Health mirrors: the source owns
  // the cadence while HealthLog stores the mirrored medication itself. The
  // legacy arithmetic intentionally answers 100 % when there are zero
  // expected doses, which is mathematically consistent but misleading when
  // rendered as adherence. Mark this shape explicitly not-applicable BEFORE
  // reading intake history or invoking the arithmetic.
  //
  // v1.39.1 (#1033) — a medication with intake tracking off keeps its
  // schedule as a record and expects nothing from it. Same not-applicable
  // shape, its own reason, so an aware client can say why.
  if (isRecordOnly(medication)) {
    return {
      applicable: false,
      notApplicableReason: "INTAKE_NOT_TRACKED",
      compliance7: NOT_APPLICABLE_LEGACY_COMPLIANCE,
      compliance30: NOT_APPLICABLE_LEGACY_COMPLIANCE,
      dailyCompliance: {},
      complianceDisplay: null,
      reportWindows: NOT_APPLICABLE_REPORT_WINDOWS,
    };
  }

  // Keep PRN behaviour unchanged. The batched endpoint already excludes PRN
  // medications, and a direct per-id read retains its existing payload.
  if (!medication.asNeeded && !expectsDoses(medication)) {
    return {
      applicable: false,
      notApplicableReason: "NO_LOCAL_SCHEDULE",
      compliance7: NOT_APPLICABLE_LEGACY_COMPLIANCE,
      compliance30: NOT_APPLICABLE_LEGACY_COMPLIANCE,
      dailyCompliance: {},
      complianceDisplay: null,
      reportWindows: NOT_APPLICABLE_REPORT_WINDOWS,
    };
  }

  // v1.15.9 — pin a single `now` and thread it into every cadence
  // computation so no block can straddle a day boundary on a slow request.
  const now = new Date();

  // Not clamped to the medication's creation: a dose recorded for a slot
  // before the creation still claims that slot in the ledger (#1028).
  const fetchFrom = new Date(now.getTime() - EVENT_FETCH_WINDOW_DAYS * DAY_MS);
  // v1.7.0 sync — tombstoned rows are excluded from the compliance read.
  // Bounded to the 366-day fetch window: every served block is a suffix of
  // the 365-day ledger window, so older rows can never change the response.
  const events = await readEvents(medication.id, fetchFrom);

  // v1.7.0 — thread the medication context so the denominator
  // routes through the canonical engine (RRULE / rolling / one-shot / PRN /
  // cyclic). `lastIntakeAt` is the latest non-skipped takenAt inside the
  // fetch window (rolling cadences re-anchor on it).
  const lastIntakeAt = lastNonSkippedTakenAt(events);
  const medicationContext = buildComplianceMedicationContext(
    medication,
    lastIntakeAt,
    userTz,
  );

  // ONE shared expansion pass for every served block (the v1.15.20
  // performance fix): bands + ledger + timeline are minted once over the
  // widest window and each sub-window is a tally over the same rows.
  const bundle = buildMedicationComplianceBundle(
    events,
    medication.schedules,
    medicationContext,
    now,
  );

  // v1.15.18 — the heatmap / line-chart daily map is bucketed from the ONE
  // unified dose-history ledger (the same bands the % + the history view
  // read), so the per-day timing split (on-time / late) and the per-day
  // missed marks can never disagree with the headline rate. The 90-day
  // window is carved out of the shared ledger by `row.at`. The ledger
  // already drops pre-existence slots no recorded dose claims, so the floor
  // is the plain 90-day window, the same one the history view reads (#1028).
  const heatmapFrom = new Date(now.getTime() - 90 * DAY_MS);

  const dailyCompliance: Record<string, DailyComplianceEntry> = {};
  const byDay = new Map<string, DailyComplianceEntry>();
  const ensureDay = (key: string): DailyComplianceEntry => {
    let entry = byDay.get(key);
    if (!entry) {
      entry = {
        expected: 0,
        expectedCount: 0,
        due: false,
        taken: 0,
        skipped: 0,
        onTime: 0,
        late: 0,
        veryLate: 0,
        early: 0,
      };
      byDay.set(key, entry);
    }
    return entry;
  };

  // Bucket each ledger row into its user-tz day. A slot row buckets on its
  // anchor; an ad-hoc row on its real take time.
  for (const row of bundle.ledgerRows) {
    if (row.at.getTime() < heatmapFrom.getTime()) continue;
    const key = userDayKey(row.at, userTz);
    const entry = ensureDay(key);
    bucketLedgerRow(entry, row);
  }

  for (const [key, entry] of byDay) {
    entry.due = entry.expectedCount > 0;
    dailyCompliance[key] = entry;
  }

  return {
    applicable: true,
    notApplicableReason: null,
    compliance7: bundle.compliance7,
    compliance30: bundle.compliance30,
    dailyCompliance,
    complianceDisplay:
      bundle.complianceDisplay &&
      (await withSlotDose(
        bundle.complianceDisplay,
        medication,
        userId,
        userTz,
        now,
      )),
    reportWindows: bundle.reportWindows,
  };
}

/**
 * One adherence figure for the whole account, in the per-medication
 * `ComplianceResult` shape, weighted by expected doses: the counts are summed
 * across every applicable medication and the rate is recomputed from the sums
 * with the same rule a single medication's tally uses
 * (`round(100 · taken / (taken + missed))`, capped at 100; `scored` is false
 * while nothing was due). Averaging the per-medication rates instead would let a
 * weekly injection weigh as much as a three-times-daily tablet.
 *
 * `streak` is the shortest per-medication streak: a day only extends the
 * account's streak when every medication's doses were taken that day.
 *
 * `null` when no medication contributes.
 */
export function aggregateCompliance(
  results: readonly ComplianceResult[],
): ComplianceResult | null {
  if (results.length === 0) return null;
  let taken = 0;
  let skipped = 0;
  let missed = 0;
  let streak = Number.POSITIVE_INFINITY;
  for (const r of results) {
    taken += r.taken;
    skipped += r.skipped;
    missed += r.missed;
    streak = Math.min(streak, r.streak);
  }
  const denominator = taken + missed;
  return {
    totalExpected: taken + skipped + missed,
    taken,
    skipped,
    missed,
    rate:
      denominator > 0
        ? Math.min(100, Math.round((taken / denominator) * 100))
        : 100,
    scored: denominator > 0,
    streak,
  };
}
