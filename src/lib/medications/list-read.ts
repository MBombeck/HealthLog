/**
 * Shared cached medications-list read for the two entry points:
 *
 *   - `GET /api/medications` (the client cell's endpoint), and
 *   - the medications RSC wrapper (`src/app/medications/page.tsx`), which
 *     server-prefetches the same payload into a dehydrated TanStack cache so
 *     the first HTML paints the medication cards instead of skeletons-until-JS.
 *
 * Both read through the SAME `caches.medications` SWR cell (keyed on
 * `userId`), so an RSC prefetch warms the API path and vice versa — the
 * builder never runs twice for one user within the 60 s fresh TTL, and the
 * write-invalidation semantics (`invalidateUserMedications`) cover both
 * readers. Mirrors `src/lib/dashboard/snapshot-read.ts` for the dashboard.
 */
import { hasUnknownContents } from "@/lib/medications/inventory/unknown-contents";
import { sendsMedicationReminders } from "@/lib/medications/auto-mark-taken";
import { medicationWindow } from "@/lib/medications/course-window";
import { loadAutoTakeRollingAnchors } from "@/lib/medications/auto-take";
import { prisma } from "@/lib/db";
import { annotate, getEvent } from "@/lib/logging/context";
import { resolveCourseFields } from "@/lib/medications/courses";
import {
  resolveMedicationCategories,
  type ResolvedMedicationCategory,
} from "@/lib/medication-category";
import {
  effectiveUnitsPerDose,
  estimateUnitsRunwayDays,
} from "@/lib/medications/supply-runway";
import { serializeScheduleUnitsPerDose } from "@/lib/medications/schedule-units-dto";
import {
  computeDisplayDue,
  OVERDUE_LOOKBACK_MS,
  toResolvedSlotMark,
  type ResolvedSlotMark,
} from "@/lib/medications/scheduling/next-due";
import { getUserTodayBounds } from "@/lib/tz/local-day";
import {
  cachedSwr,
  dayCellKey,
  caches,
  type ServerCache,
} from "@/lib/cache/server-cache";
import {
  dueSchedules,
  isRecordOnly,
  scheduleWireFields,
} from "@/lib/medications/intake-tracking";
import { liveEraStartsByMedication } from "@/lib/medications/scheduling/live-era";
import { floorWhole } from "@/lib/medications/units-per-dose";
import { resolveIntakeActionability } from "@/lib/medications/intake-actionable";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { MEDICATION_SCHEDULE_ORDER } from "@/lib/medications/read-order";
import { withShownDeliveryForm } from "@/lib/medications/delivery-form";
import { isUnmeasuredDose } from "@/lib/medications/dose-units";
import { withMedicationNote } from "@/lib/medications/medication-note";
import { withLowStockTriggers } from "@/lib/medications/low-stock-trigger";
import { offeredInjectionSites } from "@/lib/medications/injection-sites";

export type MedicationsListResult = Array<Record<string, unknown>>;

export async function buildMedicationsList(
  userId: string,
  userTz: string,
): Promise<MedicationsListResult> {
  const { start: todayStartUtc, end: todayEndUtc } = getUserTodayBounds(
    new Date(),
    userTz,
  );

  // The slots the user has already acted on near "now" (taken, skipped, or
  // auto-missed), so the next-due search can skip them. The lookahead only
  // needs the slots next to now, so the window ends two days past today; the
  // 60s list cache covers the rest.
  const resolvedWindowEnd = new Date(
    todayEndUtc.getTime() + 2 * 24 * 60 * 60 * 1000,
  );
  // v1.16.4 — the open-overdue search reaches back as far as the widest
  // band tail (weekly on-time + overdue), so the resolved-slot read must
  // cover the same horizon or a long-resolved past slot would resurface
  // as "overdue".
  const resolvedWindowStart = new Date(
    todayStartUtc.getTime() - OVERDUE_LOOKBACK_MS,
  );

  const [
    medications,
    latestIntakes,
    todayEvents,
    resolvedEvents,
    eraFloors,
    usableStock,
    inventoryCounts,
    siteOwner,
  ] = await Promise.all([
    prisma.medication.findMany({
      where: { userId },
      // v1.43 — the ingredient count only, for `hasIngredients`.
      include: {
        schedules: { orderBy: MEDICATION_SCHEDULE_ORDER },
        _count: { select: { ingredients: true } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }),
    prisma.medicationIntakeEvent.groupBy({
      by: ["medicationId"],
      // v1.7.0 sync — exclude tombstoned rows from the last-taken map.
      where: {
        userId,
        deletedAt: null,
        skipped: false,
        takenAt: { not: null },
      },
      _max: { takenAt: true },
    }),
    prisma.medicationIntakeEvent.groupBy({
      by: ["medicationId"],
      // Live, ACTIONED rows only (taken or skipped). The dashboard projector
      // mints pending rows for every slot of the day, so counting all rows
      // made `todayEventCount` cover every passed dose after any dashboard
      // visit, and the cards' overdue pill (`todayEventCount <
      // passedDoseCount`) went dark for genuinely overdue doses.
      where: {
        userId,
        deletedAt: null,
        scheduledFor: { gte: todayStartUtc, lte: todayEndUtc },
        OR: [{ takenAt: { not: null } }, { skipped: true }],
      },
      _count: { id: true },
    }),
    prisma.medicationIntakeEvent.findMany({
      where: {
        userId,
        deletedAt: null,
        scheduledFor: { gte: resolvedWindowStart, lte: resolvedWindowEnd },
        OR: [
          { takenAt: { not: null } },
          { skipped: true },
          { autoMissed: true },
        ],
      },
      // v1.16.9 — `takenAt` rides along so the ad-hoc shape
      // (`scheduledFor === takenAt`) is detectable: such a row must not
      // ±6h-resolve a DIFFERENT slot (a 14:30 ad-hoc take hid tonight's
      // genuinely-due 20:00 dose).
      select: { medicationId: true, scheduledFor: true, takenAt: true },
    }),
    // v1.16.4 — current-era floor per medication: the newest revision's
    // `validUntil` is where the LIVE schedule rows became valid. The
    // open-overdue search mints from the live rows, so it must not reach
    // past this boundary into a previous era's cadence.
    prisma.medicationScheduleRevision.groupBy({
      by: ["medicationId"],
      // Superseded rows are audit records — a correction may have
      // shortened the era, so the boundary reads only active rows.
      where: { medication: { userId }, supersededByRevisionId: null },
      _max: { validUntil: true },
    }),
    // v1.16.10 — usable stock per medication (one batched aggregate,
    // not per-row): the sum of `unitsRemaining` over ACTIVE / IN_USE
    // containers with units left — the same usable-container filter
    // the GLP-1 details endpoint applies. Feeds the list payload's
    // `stockUnitsRemaining` / `stockDosesRemaining` for the table view.
    prisma.medicationInventoryItem.groupBy({
      by: ["medicationId"],
      where: {
        userId,
        state: { in: ["ACTIVE", "IN_USE"] },
        unitsRemaining: { gt: 0 },
      },
      _sum: { unitsRemaining: true },
    }),
    // …and the any-state item count, so a medication whose containers
    // are all used up / expired reads as stock 0 (tracking is ON, the
    // supply ran out) instead of null (tracking off).
    prisma.medicationInventoryItem.groupBy({
      by: ["medicationId", "state"],
      where: { userId },
      _min: { unitsTotal: true },
    }),
    // The account-wide injection-site exclusion, for the resolved
    // `offeredInjectionSites` each row publishes.
    prisma.user.findUnique({
      where: { id: userId },
      select: { globalExcludedInjectionSites: true },
    }),
  ]);

  const resolvedSlotsByMedId = new Map<string, ResolvedSlotMark[]>();
  for (const e of resolvedEvents) {
    const mark = toResolvedSlotMark(e);
    const list = resolvedSlotsByMedId.get(e.medicationId);
    if (list) list.push(mark);
    else resolvedSlotsByMedId.set(e.medicationId, [mark]);
  }

  // The live era start per medication (see `live-era.ts`).
  const eraStartByMedId = liveEraStartsByMedication(eraFloors);

  const lastTakenAtByMedicationId = Object.fromEntries(
    latestIntakes.map((entry) => [
      entry.medicationId,
      entry._max.takenAt ? entry._max.takenAt.toISOString() : null,
    ]),
  );
  // v1.7.0 — Date-typed last-intake map for the engine
  // (rolling cadences re-anchor on it). Same groupBy as the ISO map.
  const lastTakenAtDateByMedicationId = Object.fromEntries(
    latestIntakes.map((entry) => [entry.medicationId, entry._max.takenAt]),
  );
  const todayEventCountByMedId = Object.fromEntries(
    todayEvents.map(
      (entry: { medicationId: string; _count: { id: number } }) => [
        entry.medicationId,
        entry._count.id,
      ],
    ),
  );

  const usableUnitsByMedId = new Map<string, number>();
  for (const entry of usableStock) {
    usableUnitsByMedId.set(
      entry.medicationId,
      Number(entry._sum.unitsRemaining ?? 0),
    );
  }
  const trackedMedIds = new Set(inventoryCounts.map((e) => e.medicationId));
  for (const { medicationId, state, _min } of inventoryCounts) {
    if (hasUnknownContents({ state, unitsTotal: _min.unitsTotal })) {
      trackedMedIds.delete(medicationId);
    }
  }

  let categoryMap: Record<string, ResolvedMedicationCategory> = {};
  try {
    categoryMap = await resolveMedicationCategories(
      medications.map((m) => m.id),
    );
  } catch {
    getEvent()?.addWarning("Medication categories could not be loaded");
  }

  // v1.7.0 — server-computed next due instant. Time-derived;
  // the list GET is cached 60 s on userId, so a 60 s staleness window is
  // accepted here as it already is for `todayEventCount`.
  const now = new Date();
  // v1.40 (#1024) — every medication's courses, two queries for the list.
  const courseFieldsByMed = await resolveCourseFields(medications, now, userTz);
  // v1.42.2 — a rolling cadence under auto-take stands where the auto-take
  // job will record next, so the card shows that slot (see `auto-take.ts`).
  const engineLastIntakeAt = await loadAutoTakeRollingAnchors(prisma, {
    userId,
    medicationIds: medications.filter((m) => m.autoMarkTaken).map((m) => m.id),
    now,
    userTz,
    lastIntakeAt: (id) => lastTakenAtDateByMedicationId[id] ?? null,
  });

  return medications.map((m) => {
    // v1.39.1 (#1033) — intake tracking off: the stored rows are a record,
    // not a dose plan. Nothing is due and no runway derives from them.
    const liveSchedules = dueSchedules(m);
    // v1.16.4 — an OPEN passed slot (anchor passed, catch-up band open,
    // unresolved) surfaces FIRST, else the future next-due. `nextDueOverdue`
    // is the resolver's `isDoseOverdue` on it: past the on-time window.
    const display = computeDisplayDue({
      medication: {
        id: m.id,
        ...medicationWindow(m),
        oneShot: m.oneShot,
        createdAt: m.createdAt,
      },
      schedules: liveSchedules,
      now,
      userTz,
      lastIntakeAt: engineLastIntakeAt(m.id),
      resolvedSlots: resolvedSlotsByMedId.get(m.id) ?? [],
      eraStart: eraStartByMedId.get(m.id) ?? null,
    });
    const displaySchedule =
      display?.scheduleId === undefined
        ? null
        : (liveSchedules.find(
            (schedule) => schedule.id === display.scheduleId,
          ) ?? null);
    // A prior-day rolling occurrence can remain the one authoritative
    // actionable dose while today's same HH:mm window has already passed.
    // The client window reducer uses this count to decide whether a passed
    // local clock window is uncovered. Account for exactly that one rolling
    // window here so GLP-1/take-all keep the server's prior scheduledFor
    // instead of rebinding it onto today's date. Other sibling windows remain
    // uncovered because the adjustment is only +1.
    // A display slot before today is always an open one, due or overdue.
    const carriesPriorRollingOccurrence =
      display !== null &&
      display.at.getTime() < todayStartUtc.getTime() &&
      displaySchedule?.rollingIntervalDays !== null &&
      displaySchedule?.rollingIntervalDays !== undefined;
    // Dose-derived stock for the table view. NULL with no inventory items at
    // all (tracking off); 0 when every container is used up / expired.
    // Unknown (an application, a pack of unknown contents): NULL as well.
    const tracked = trackedMedIds.has(m.id) && !isUnmeasuredDose(m.dose);
    const stockUnitsRemaining = tracked
      ? (usableUnitsByMedId.get(m.id) ?? 0)
      : null;
    // #219 / iOS #25 — schedules on the wire carry both the raw nullable
    // per-slot units AND the server-resolved effective value.
    const schedulesDto = serializeScheduleUnitsPerDose(
      m.schedules,
      m.unitsPerDose,
    );
    const liveSchedulesDto = isRecordOnly(m) ? [] : schedulesDto;
    // v1.37.19 — slot-aware doses figure: divide the units pool by the
    // schedule-weighted average units per dose, not the medication-level
    // column alone (wrong for any per-slot medication). Falls back to the
    // medication level when no schedule derives a consumption rate.
    const stockDosesRemaining =
      stockUnitsRemaining === null
        ? null
        : floorWhole(
            stockUnitsRemaining /
              effectiveUnitsPerDose(schedulesDto, Number(m.unitsPerDose)),
          );
    // v1.37.19 — projected runway in whole days on the wire (the low-stock
    // engine's burn-rate math, slot-aware). NULL when inventory tracking is
    // off or no schedule derives a consumption rate; 0 when the supply ran
    // out. Published resolved so no client re-derives the cadence math.
    const runwayDays =
      stockUnitsRemaining === null
        ? null
        : estimateUnitsRunwayDays(
            stockUnitsRemaining,
            liveSchedulesDto,
            Number(m.unitsPerDose),
          );
    const { _count: counts, ...row } = m;
    return {
      // The row with its sealed note swapped for the decrypted `note`
      // (#1371); the ciphertext column never reaches the wire or the cache.
      ...withMedicationNote(withShownDeliveryForm(row)),
      // v1.43 — whether a composition per unit is stored; the detail read
      // carries the composition itself.
      hasIngredients: counts.ingredients > 0,
      // v1.16.12 — Decimal → number so the wire stays a JSON number, not
      // the string Prisma would otherwise serialise a Decimal to.
      unitsPerDose: Number(m.unitsPerDose),
      // #219 — same Decimal → number unwrap for the per-schedule column.
      // v1.39.1 (#1033) — `schedules: []` plus `recordedSchedules` when
      // intake tracking is off (see `scheduleWireFields`).
      ...scheduleWireFields(m.trackIntake, schedulesDto),
      category: categoryMap[m.id]?.category ?? "OTHER",
      // v1.40 (#1041) — the decrypted label of a custom category; null for
      // a built-in one, which every client localises from `category`.
      categoryLabel: categoryMap[m.id]?.categoryLabel ?? null,
      // v1.40 (#1024) — `courses`, `courseCount`, `previousCourseEndedOn`,
      // `canStartCourse`. `startsOn`/`endsOn`/`courseStatus` stay the current
      // course, which the row projects.
      ...courseFieldsByMed.get(m.id),
      // v1.32.25 — provenance echo. Surfacing the mirror source lets the
      // web UI and an operator tell an externally-mirrored row (today only
      // Apple Health) from a native HealthLog medication. NULL for a native
      // medication.
      externalSource: m.externalSource ?? null,
      // #1784 — the sites a picker offers, resolved here so no client
      // re-derives "empty means every site" or the account exclusion.
      offeredInjectionSites: offeredInjectionSites(
        m,
        siteOwner?.globalExcludedInjectionSites ?? [],
      ),
      lastTakenAt: lastTakenAtByMedicationId[m.id] ?? null,
      todayEventCount:
        (todayEventCountByMedId[m.id] ?? 0) +
        (carriesPriorRollingOccurrence ? 1 : 0),
      nextDueAt: display ? display.at.toISOString() : null,
      // v1.42.2 — the server's own reminder decision, published resolved.
      remindersActive: sendsMedicationReminders(m, { now, timeZone: userTz }),
      nextDueOverdue: display?.overdue ?? false,
      nextDueScheduleId: display?.scheduleId ?? null,
      // v1.39.4 (#1040) — whether the card offers taken / skip today, and
      // the course position it derives from. Resolved here so no client
      // re-derives the calendar-day rule.
      ...resolveIntakeActionability(m, now, userTz),
      stockUnitsRemaining,
      stockDosesRemaining,
      runwayDays,
    };
  });
}

/**
 * Resolve + read the medications list through the SWR cache for an already
 * authenticated user row. Shared by the API route and the RSC prefetch; the
 * `User` row is in hand at both call sites, so there is no extra round-trip.
 */
export async function readMedicationsListCached(user: {
  id: string;
  timezone: string | null;
}): Promise<MedicationsListResult> {
  const userTz = user.timezone || DEFAULT_TIMEZONE;
  return cachedSwr(
    caches.medications as ServerCache<MedicationsListResult>,
    dayCellKey(user.id, userTz),
    async () =>
      withLowStockTriggers(
        user.id,
        await buildMedicationsList(user.id, userTz),
      ),
    annotate,
  );
}
