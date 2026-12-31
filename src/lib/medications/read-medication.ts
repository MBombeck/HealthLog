/**
 * Read one medication: `GET /api/medications/{id}`.
 *
 * The route authenticates (READ over the `medications` section) and answers
 * the 404; the fetch, the category enrichment, the server-computed next due
 * instant, the stock and runway, the composition, the courses and the related
 * records are resolved here, in the order they always were. `null` means the
 * medication is not the record's.
 */
import { UNKNOWN_CONTENTS_WHERE } from "@/lib/medications/inventory/unknown-contents";
import { resolveServerLocale } from "@/lib/i18n/server-locale";
import type { Medication, MedicationSchedule } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { sendsMedicationReminders } from "@/lib/medications/auto-mark-taken";
import { toIngredientDtos } from "@/lib/medications/ingredients/composition";
import { annotate } from "@/lib/logging/context";
import type { SessionUser } from "@/lib/auth/session-user";
import { resolveMedicationCategories } from "@/lib/medication-category";
import { resolveCourseFields } from "@/lib/medications/courses";
import { DOSE_LEDGER_MEDICATION_INCLUDE } from "@/lib/medications/dose-state/ledger";
import {
  loadNextDoses,
  nextDueFields,
} from "@/lib/medications/dose-state/next-dose";
import {
  effectiveUnitsPerDose,
  estimateUnitsRunwayDays,
} from "@/lib/medications/supply-runway";
import { serializeScheduleUnitsPerDose } from "@/lib/medications/schedule-units-dto";
import { offeredInjectionSites } from "@/lib/medications/injection-sites";
import {
  isRecordOnly,
  scheduleWireFields,
} from "@/lib/medications/intake-tracking";
import { floorWhole } from "@/lib/medications/units-per-dose";
import { resolveIntakeActionability } from "@/lib/medications/intake-actionable";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { buildRelated } from "@/lib/links/related";
import {
  courseActionAuthority,
  withCourseActionAuthority,
} from "@/lib/medications/course-authority";
import { MEDICATION_SCHEDULE_ORDER } from "@/lib/medications/read-order";
import { withShownDeliveryForm } from "@/lib/medications/delivery-form";
import { isUnmeasuredDose } from "@/lib/medications/dose-units";
import { withMedicationNote } from "@/lib/medications/medication-note";
import {
  buildLeafletSearch,
  type MedicineRegistryChoice,
} from "@/lib/medications/leaflet-registries";
import { resolvedLowStockTriggerDays } from "@/lib/medications/low-stock-trigger";
import { resolveEffectiveTargets } from "@/lib/medications/efficacy/effective-targets";
import { readsBelowMinimumStock } from "@/lib/medications/minimum-stock";
import { NOT_MERGED_AWAY } from "@/lib/medications/merge/not-merged";

export type ReadUser = Pick<SessionUser, "id" | "timezone" | "locale">;
type MedicationWithSchedules = Medication & {
  schedules: MedicationSchedule[];
};

/**
 * The next dose. Read by id: a create or an edit passes the row it wrote,
 * which carries neither the archived plans nor the pauses.
 */
async function loadNextDose(
  user: ReadUser,
  id: string,
  userTz: string,
  now: Date,
) {
  const medications = await prisma.medication.findMany({
    where: { id, userId: user.id, ...NOT_MERGED_AWAY },
    include: DOSE_LEDGER_MEDICATION_INCLUDE,
    orderBy: { id: "asc" },
  });
  const doses = await loadNextDoses({
    userId: user.id,
    userTz,
    now,
    medications,
  });
  return doses.get(id) ?? null;
}

/**
 * Stock + runway on the detail wire, mirroring the list payload's semantics:
 * NULL stock = inventory tracking off, 0 = the supply ran out; runwayDays via
 * the slot-aware burn rate. Published resolved so no client re-derives the
 * inheritance / cadence math.
 */
async function loadStock(
  user: ReadUser,
  id: string,
  medication: MedicationWithSchedules,
) {
  const [usableStock, anyItemCount, unknownCount] = await Promise.all([
    prisma.medicationInventoryItem.aggregate({
      where: {
        userId: user.id,
        medicationId: id,
        state: { in: ["ACTIVE", "IN_USE"] },
        unitsRemaining: { gt: 0 },
      },
      _sum: { unitsRemaining: true },
    }),
    prisma.medicationInventoryItem.count({
      where: { userId: user.id, medicationId: id },
    }),
    prisma.medicationInventoryItem.count({
      where: { userId: user.id, medicationId: id, ...UNKNOWN_CONTENTS_WHERE },
    }),
  ]);
  const schedulesDto = serializeScheduleUnitsPerDose(
    medication.schedules,
    medication.unitsPerDose,
  );
  const stockUnitsRemaining =
    // An application says nothing about what is left in the pack.
    anyItemCount > 0 && unknownCount === 0 && !isUnmeasuredDose(medication.dose)
      ? Number(usableStock._sum.unitsRemaining ?? 0)
      : null;
  const stockDosesRemaining =
    stockUnitsRemaining === null
      ? null
      : floorWhole(
          stockUnitsRemaining /
            effectiveUnitsPerDose(
              schedulesDto,
              Number(medication.unitsPerDose),
            ),
        );
  const runwayDays =
    stockUnitsRemaining === null
      ? null
      : estimateUnitsRunwayDays(
          stockUnitsRemaining,
          isRecordOnly(medication) ? [] : schedulesDto,
          Number(medication.unitsPerDose),
        );
  const prefsRow = await prisma.user.findUnique({
    where: { id: medication.userId },
    select: { notificationPrefs: true },
  });
  const lowStockTriggerDays = resolvedLowStockTriggerDays({
    notificationPrefs: prefsRow?.notificationPrefs ?? null,
    reorderLeadDays: medication.reorderLeadDays,
    schedules: isRecordOnly(medication) ? [] : schedulesDto,
  });
  return {
    schedulesDto,
    stockUnitsRemaining,
    stockDosesRemaining,
    runwayDays,
    lowStockTriggerDays,
  };
}

/** The detail answer of one medication, or null for the route's 404. */
export async function readMedication(input: {
  user: ReadUser;
  grantId: string | null;
  id: string;
  /** The caller's medicine registry (#1430), for `leafletSearch`. */
  leafletRegistry: MedicineRegistryChoice;
}): Promise<Record<string, unknown> | null> {
  const { user, grantId, id, leafletRegistry } = input;
  const medication = await prisma.medication.findUnique({
    where: { id, ...NOT_MERGED_AWAY },
    include: { schedules: { orderBy: MEDICATION_SCHEDULE_ORDER } },
  });

  if (!medication || medication.userId !== user.id) {
    return null;
  }
  return medicationDetail({
    user,
    grantId,
    medication,
    announce: true,
    leafletRegistry,
  });
}

/**
 * The read model of a medication row in hand: the detail answer, and the
 * answer of a create or an edit, which pass the row they just wrote so they
 * answer exactly what `GET /api/medications/{id}` would.
 */
export async function medicationDetail(input: {
  user: ReadUser;
  grantId: string | null;
  medication: MedicationWithSchedules;
  /**
   * Name the request's action `medication.get`. A write answering with the
   * read model passes false and keeps its own action.
   */
  announce: boolean;
  /**
   * #1430 — the CALLER's medicine registry (the person in front of the
   * screen, not the record), from which `leafletSearch` is built.
   */
  leafletRegistry: MedicineRegistryChoice;
}): Promise<Record<string, unknown>> {
  const { user, grantId, medication } = input;
  const id = medication.id;

  let category = "OTHER";
  let categoryLabel: string | null = null;
  try {
    const categories = await resolveMedicationCategories([id]);
    category = categories[id]?.category ?? "OTHER";
    categoryLabel = categories[id]?.categoryLabel ?? null;
  } catch {
    // Category enrichment is optional
  }

  const now = new Date();
  const userTz = user.timezone || DEFAULT_TIMEZONE;
  const next = await loadNextDose(user, id, userTz, now);

  if (input.announce) {
    annotate({
      action: {
        name: "medication.get",
        entity_type: "medication",
        entity_id: id,
      },
    });
  }

  const {
    schedulesDto,
    stockUnitsRemaining,
    stockDosesRemaining,
    runwayDays,
    lowStockTriggerDays,
  } = await loadStock(user, id, medication);

  // The composition per unit, labelled in the account language.
  const ingredientRows = await prisma.medicationIngredient.findMany({
    where: { medicationId: id, userId: user.id },
    select: {
      nutrient: true,
      amountPerUnit: true,
      unit: true,
      enteredAmount: true,
      enteredUnit: true,
    },
  });

  // The courses, resolved on the server (#1024).
  const courseFields = (
    await resolveCourseFields(
      [medication],
      now,
      user.timezone || DEFAULT_TIMEZONE,
    )
  ).get(id);

  // #1784 — the account-wide exclusion behind `offeredInjectionSites`.
  const siteOwner = await prisma.user.findUnique({
    where: { id: user.id },
    select: { globalExcludedInjectionSites: true },
  });

  const lastTake = await prisma.medicationIntakeEvent.aggregate({
    where: {
      userId: user.id,
      medicationId: id,
      deletedAt: null,
      skipped: false,
      takenAt: { not: null },
    },
    _max: { takenAt: true },
  });

  const body = {
    // The row with its sealed note swapped for the decrypted `note` (#1371);
    // the ciphertext column never leaves the server.
    ...withMedicationNote(withShownDeliveryForm(medication)),
    unitsPerDose: Number(medication.unitsPerDose),
    // `schedules: []` plus `recordedSchedules` when intake tracking is off
    // (#1033, see `scheduleWireFields`).
    ...scheduleWireFields(medication.trackIntake, schedulesDto),
    category,
    categoryLabel,
    ...courseFields,
    // #1784 — the sites a picker offers, resolved (see the list read).
    offeredInjectionSites: offeredInjectionSites(
      medication,
      siteOwner?.globalExcludedInjectionSites ?? [],
    ),
    ...nextDueFields(next),
    // The server's own reminder decision, published resolved.
    remindersActive: sendsMedicationReminders(medication, {
      now,
      timeZone: userTz,
    }),
    lastTakenAt: lastTake._max.takenAt?.toISOString() ?? null,
    // See `resolveIntakeActionability` (#1040).
    ...resolveIntakeActionability(
      medication,
      now,
      user.timezone || DEFAULT_TIMEZONE,
    ),
    stockUnitsRemaining,
    stockDosesRemaining,
    runwayDays,
    lowStockTriggerDays,
    ingredients: toIngredientDtos(
      ingredientRows,
      await resolveServerLocale({ userLocale: user.locale ?? null }),
    ),
    // #1430 — the official registry search for this medication, built from
    // the static template table; null when the caller chose no registry.
    // Nothing is fetched: a client opens `url` in a new tab.
    leafletSearch: buildLeafletSearch(input.leafletRegistry, medication),
    // #2348: whether the effect view has a target, the person's own pick
    // included. The same rule as `eligible` on the efficacy read.
    hasEffectTarget:
      !medication.oneShot &&
      (await resolveEffectiveTargets(medication)).targets.length > 0,
    // The records this medication relates to (`src/lib/links/`).
    related: await buildRelated(prisma, {
      userId: user.id,
      grantId,
      kind: "medication",
      id,
    }),
  };
  // End and Start as the CALLER may press them (#1280).
  return withCourseActionAuthority(
    { ...body, belowMinimumStock: readsBelowMinimumStock(body) },
    await courseActionAuthority(grantId),
  );
}
