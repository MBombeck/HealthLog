/**
 * v1.16.11 — medication low-stock notifications (one engine, every
 * tracked medication).
 *
 * Generalises the GLP-1-only low-stock surface (the fixed 4-dose
 * `lowStock` flag the GLP-1 details endpoint computes for its card)
 * into one daily pass over EVERY medication with tracked inventory.
 * The GLP-1 case needs nothing special here: its weekly schedule flows
 * through the same runway math as any other cadence — the card flag
 * stays as the locked iOS read-model, the notification is this engine.
 *
 * Trigger: a medication qualifies when it has tracked inventory (at
 * least one container ever registered — the list payload's
 * `stockUnitsRemaining` non-null predicate) AND its projected runway
 * in days falls strictly below the user's threshold. Runway reuses the
 * shared math verbatim:
 *   - available units: `summariseSupply` (ACTIVE / IN_USE with units
 *     left; EXPIRED visible but never available),
 *   - daily consumption: `estimateDailyDoseCount` over the schedules
 *     (the detail Übersicht's `estimateRunwayDays` source),
 * so the push can never disagree with the detail page's "lasts about
 * N more days" line. A medication whose schedules derive no daily
 * consumption (none, or zero times) has NO runway and never notifies.
 *
 * Threshold: per-user `notificationPrefs.medication.lowStockRunwayDays`
 * (1–60 days, default 7, `null` = off) — surfaced on
 * `GET /api/settings/reminder-thresholds`, written through
 * `PATCH /api/auth/me/notification-prefs`.
 *
 * v1.17.0 — reorder lead time. The bare runway floor fired a sparse
 * cadence (e.g. a weekly injection) only when ~1 dose was left — too
 * late to reorder. The effective trigger widens the floor to
 * `max(lowStockRunwayDays, leadDays + cadenceIntervalDays)` so the
 * warning lands BEFORE the last dose for any cadence. `leadDays` is the
 * per-medication `Medication.reorderLeadDays` override, else the
 * user-level `notificationPrefs.medication.reorderLeadDays` default
 * (0–60, default 10). Because the trigger is a `max(...)` over the
 * user's floor it never shrinks anyone's current threshold.
 *
 * Anti-spam: notify ONCE per threshold crossing. The stamp lives on
 * the medication row (`lowStockNotifiedAt` +
 * `lowStockNotifiedThresholdDays`); the pass clears it (re-arms) when
 * the runway rises back to / above the threshold (refill), and a
 * stamped threshold that differs from the current one counts as
 * re-armed so a threshold change is heard. A dispatch that reaches no
 * channel leaves the stamp clear, so tomorrow's tick retries.
 *
 * clientManaged is deliberately NOT consulted: that suppression
 * contract covers reminders a client can schedule locally
 * (MEDICATION_REMINDER dose slots, cycle predictions). Inventory state
 * is server-side only — no client can derive it — so this event
 * follows the COACH_NUDGE posture (server-only, prefs-gated).
 *
 * Inactive / paused medications are skipped: nothing consumes their
 * stock, so their runway is not falling. So is a medication whose course has
 * ended on the person's clock; a course that has not started yet still warns,
 * since its stock is about to be needed. And so is every medication of a
 * person who switched the Medications module off, as the mood reminder does
 * for the Mood module.
 *
 * As-needed (PRN) medications have no cadence and so no runway in days.
 * Once the runway math stopped counting a PRN schedule as a daily dose,
 * a medication taken only as needed never warned at all. It now warns on
 * an absolute floor instead: `AS_NEEDED_LOW_STOCK_DOSES` doses or fewer
 * left, once per crossing, with the same stamp and re-arm rule.
 *
 * #2248: a minimum stock of the person's own (`Medication.minimumStockDoses`)
 * takes the place of that floor, and gives a scheduled medication a second
 * way to be low beside its days. It is told once per refill: added stock
 * clears the stamp (`inventory/service.ts`), whether or not it reaches the
 * minimum. The days rule names the dates, so it is still told after a
 * notification for the minimum alone; that makes two per refill at most. The
 * standing notice is `belowMinimumStock` on the reads.
 */
import { UNKNOWN_CONTENTS_WHERE } from "@/lib/medications/inventory/unknown-contents";
import { isUnmeasuredDose } from "@/lib/medications/dose-units";
import { activeAccount } from "@/lib/account-deletion/active-account";
import type { PrismaClient } from "@/generated/prisma/client";
import {
  classifyLowStockState,
  effectiveUnitsPerDose,
  estimateDailyDoseCount,
  runwayDaysFromDoses,
  lowStockTriggerDays,
  supplyRunwayDates,
  type RunwaySchedule,
} from "@/lib/medications/supply-runway";
import {
  detectSupplyUnderflow,
  summariseSupply,
  type SupplyItem,
} from "@/lib/medications/inventory/summary";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import {
  resolveLowStockRunwayDays,
  resolveReorderLeadDays,
} from "@/lib/validations/notification-prefs";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { coerceLocale, type Locale } from "@/lib/i18n/config";
import { resolveJobLocale } from "@/lib/i18n/job-locale";
import { annotate, getEvent } from "@/lib/logging/context";
import { TRACKED_INTAKE_WHERE } from "@/lib/medications/intake-tracking";
import { isModuleEnabled } from "@/lib/modules/gate";
import { MEDICATION_WINDOW_SELECT } from "@/lib/medications/course-window";
import { isMedicationActiveAt } from "@/lib/medications/medication-active";
import { isBelowMinimumStock } from "@/lib/medications/minimum-stock";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { isLocalHour } from "@/lib/tz/local-hour";
import { MEDICATION_LOW_STOCK_LOCAL_HOUR } from "@/lib/jobs/medication-low-stock-queue";

/**
 * An as-needed medication warns when this many doses or fewer are left: no
 * cadence says how many days that is, so the floor is a dose count.
 */
export const AS_NEEDED_LOW_STOCK_DOSES = 2;

/**
 * A medication whose stock the pass watches: active, unpaused, with intake
 * tracked (#1033, no dose consumes the stock of one kept as a record) and
 * with tracked inventory (any container ever registered, none in use whose
 * contents nobody said).
 */
const WATCHED_MEDICATION_WHERE = {
  active: true,
  pausedAt: null,
  ...TRACKED_INTAKE_WHERE,
  inventoryItems: { some: {}, none: UNKNOWN_CONTENTS_WHERE },
};

export interface MedicationLowStockSummary {
  usersScanned: number;
  skippedThresholdOff: number;
  skippedModuleDisabled: number;
  skippedCourseEnded: number;
  medicationsEvaluated: number;
  notified: number;
  rearmed: number;
  skippedAlreadyNotified: number;
  skippedAboveThreshold: number;
  skippedNoRunway: number;
  skippedNoChannel: number;
  failed: number;
}

export interface LowStockEvaluation {
  /** Whole days the available supply covers; null = no runway derivable. */
  runwayDays: number | null;
  dosesRemaining: number;
  unitsRemaining: number;
  /**
   * Units sitting in containers that were declared unusable. Never part
   * of the runway — but "you have nothing left" and "everything you have
   * left is written off" are different errands, so the push has to be
   * able to tell them apart.
   */
  expiredUnits: number;
  /**
   * Taken only as needed: the medication says so (it then has no schedule at
   * all), or its schedules are PRN and none consumes on a cadence. Such a
   * medication warns on the dose floor, not on days.
   */
  asNeeded: boolean;
}

/**
 * Shared runway evaluation: `summariseSupply` availability semantics ÷
 * `estimateDailyDoseCount` consumption. Exported for the unit tests.
 * Zero available doses with a consuming schedule is runway 0 (below
 * every threshold); no consuming schedule is `null` (never notifies).
 */
export function evaluateMedicationRunway(
  items: readonly SupplyItem[],
  unitsPerDose: number,
  schedules: RunwaySchedule[],
  /** `Medication.asNeeded`: such a medication carries no schedule row. */
  asNeeded: boolean,
): LowStockEvaluation {
  // v1.37.19 — divide the pool by the schedule-weighted average units per
  // dose, so a per-slot medication's doses/runway match the wire figures.
  const supply = summariseSupply(
    items,
    effectiveUnitsPerDose(schedules, unitsPerDose),
  );
  // v1.18.11 (#31) — server-side observability for the central stock clamp.
  // `summariseSupply` floors a corrupt/legacy negative pool to zero; this is
  // the request-scoped seam that records the underflow so the data defect
  // stays visible if it ever recurs.
  const underflow = detectSupplyUnderflow(items);
  if (underflow) {
    annotate({
      action: { name: "medication.inventory.underflow" },
      meta: {
        raw_units_remaining: underflow.rawUnitsRemaining,
        raw_units_total: underflow.rawUnitsTotal,
        clamped_units_remaining: underflow.clampedUnitsRemaining,
        available_count: underflow.availableCount,
      },
    });
  }
  const perDay = estimateDailyDoseCount(schedules);
  if (perDay <= 0) {
    return {
      runwayDays: null,
      dosesRemaining: supply.dosesRemaining,
      unitsRemaining: supply.unitsRemaining,
      expiredUnits: supply.expiredUnits,
      asNeeded:
        asNeeded || schedules.some((sched) => sched.scheduleType === "PRN"),
    };
  }
  const runwayDays = runwayDaysFromDoses(supply.dosesRemaining, schedules) ?? 0;
  return {
    runwayDays,
    dosesRemaining: supply.dosesRemaining,
    unitsRemaining: supply.unitsRemaining,
    expiredUnits: supply.expiredUnits,
    asNeeded: false,
  };
}

/**
 * The schedules that draw on the stock, their per-slot units as numbers, so
 * the runway math and the wire's `runwayDays` read the identical shape. None
 * for a dose in applications, which takes no known amount.
 */
function consumingSchedules(med: {
  dose: string;
  schedules: readonly (Omit<RunwaySchedule, "unitsPerDose"> & {
    unitsPerDose: unknown;
  })[];
}): RunwaySchedule[] {
  if (isUnmeasuredDose(med.dose)) return [];
  return med.schedules.map((sched) => ({
    ...sched,
    unitsPerDose:
      sched.unitsPerDose === null ? null : Number(sched.unitsPerDose),
  }));
}

export type LowStockDecision =
  | "notify"
  | "rearm"
  | "skip_above_threshold"
  | "skip_already_notified"
  | "skip_no_runway";

/**
 * Pure crossing logic — exported for the unit tests so the boundary /
 * dedupe / re-arm semantics stay pinned without a DB.
 *
 * v1.17.0 — the comparison is against the EFFECTIVE trigger
 * (`triggerDays`), which the caller derives via `lowStockTriggerDays`
 * from the user's `lowStockRunwayDays` floor, the reorder lead time, and
 * the cadence interval. The boundary is now `runway ≤ triggerDays` (was
 * strictly-below the bare floor): a weekly cadence whose runway equals
 * one dose-interval still fires with reorder headroom.
 *
 * Every cadence WIDENS by the lead (the default lead is 10, so a daily
 * med's trigger becomes max(7, 10 + 1) = 11 and it now alerts ~4 days
 * earlier than the pre-v1.17.0 `< 7`). The boundary only ever moves the
 * alert EARLIER, never later — `triggerDays` is `max(floor, …)`, so it
 * can never drop below the user's floor and no one's current threshold
 * shrinks. A daily med keeps the old `< 7` boundary ONLY at lead 0
 * (trigger stays 7); the "unchanged daily" case in the tests pins that
 * lead-0 corner, not the default.
 *
 *   runway ≤ trigger  → notify, unless the stamp already records THIS
 *                       trigger's crossing (`skip_already_notified`).
 *                       A stamp written against a DIFFERENT trigger
 *                       counts as re-armed and notifies again.
 *   runway > trigger  → re-arm (clear the stamp) when one is set;
 *                       otherwise nothing to do.
 *   runway null       → no runway derivable (schedule-less) — never
 *                       notifies, stamp untouched (but see the body).
 *
 * The re-arm stamp records `triggerDays`, not the bare floor, so a
 * change to EITHER the user threshold or the reorder lead re-arms the
 * medication and the user hears the next crossing.
 *
 * #2248: with a minimum stock of the person's own (`belowMinimum` not null)
 * the medication is low when either rule says so, and whatever was told stands
 * until neither does or stock is added. A stamp without a threshold was
 * written for the minimum alone: the days rule still notifies once after it,
 * with its dates. Raising the minimum sends nothing again.
 */
export function decideLowStockAction(input: {
  runwayDays: number | null;
  triggerDays: number;
  notifiedAt: Date | null;
  notifiedThresholdDays: number | null;
  /** Below the person's own minimum; null when none is set. */
  belowMinimum?: boolean | null;
}): LowStockDecision {
  const told = input.notifiedAt !== null;
  if (input.belowMinimum != null) {
    const byDays =
      input.runwayDays !== null && input.runwayDays <= input.triggerDays;
    if (!byDays && !input.belowMinimum) {
      return told ? "rearm" : "skip_above_threshold";
    }
    const datesUntold = byDays && input.notifiedThresholdDays === null;
    return told && !datesUntold ? "skip_already_notified" : "notify";
  }
  if (input.runwayDays === null) {
    // A stamp without a threshold was written for a minimum since removed.
    return told && input.notifiedThresholdDays === null
      ? "rearm"
      : "skip_no_runway";
  }
  if (input.runwayDays > input.triggerDays) {
    return told ? "rearm" : "skip_above_threshold";
  }
  if (told && input.notifiedThresholdDays === input.triggerDays) {
    return "skip_already_notified";
  }
  return "notify";
}

/**
 * v1.17.0 — localised push copy. When the supply data is rich enough to
 * date (`runwayDays >= 1` with a derivable cadence) the body names the
 * two concrete dates — "Supply runs out ~<date> — reorder by <date>" —
 * so the user can act without doing the arithmetic. The `last_dose`
 * state gets its own calmer line (the final dose is imminent; the
 * reorder-by date has already passed). Runway 0 keeps the depleted line;
 * a thin / undatable supply keeps the days/units fallback so the push
 * never reads broken.
 */
export function buildLowStockPayload(input: {
  locale: string | null | undefined;
  medName: string;
  runwayDays: number;
  unitsRemaining: number;
  expiredUnits: number;
  leadDays: number;
  triggerDays: number;
  schedules: RunwaySchedule[];
  today: Date;
  /** Taken as needed: no dates to name, only what is left. */
  asNeeded?: boolean;
  /** Low by the person's own minimum alone: the two dose counts. */
  minimum?: { dosesRemaining: number; minimumStockDoses: number } | null;
}): { title: string; body: string } {
  const t = getServerTranslator(coerceLocale(input.locale)).t;
  const title = t("lowStockReminders.title", { medName: input.medName });

  // Every pack left was written off: that is its own errand, said first.
  const allExpired = input.unitsRemaining <= 0 && input.expiredUnits > 0;
  if (input.minimum && !allExpired) {
    return {
      title,
      body: t("lowStockReminders.bodyMinimum", {
        medName: input.medName,
        doses: input.minimum.dosesRemaining,
        minimum: input.minimum.minimumStockDoses,
      }),
    };
  }

  if (input.asNeeded && !allExpired) {
    return {
      title,
      body: t("lowStockReminders.bodyAsNeeded", {
        medName: input.medName,
        units: input.unitsRemaining,
      }),
    };
  }

  if (input.runwayDays < 1) {
    // Nothing usable left. Whether that means the packs are empty or
    // that every remaining unit was written off is the difference
    // between "reorder" and "check whether that really is unusable", so
    // the two get different copy.
    if (allExpired) {
      return {
        title,
        body: t("lowStockReminders.bodyExpired", {
          medName: input.medName,
          units: input.expiredUnits,
        }),
      };
    }
    return {
      title,
      body: t("lowStockReminders.bodyToday", {
        medName: input.medName,
        units: input.unitsRemaining,
      }),
    };
  }

  const state = classifyLowStockState({
    runwayDays: input.runwayDays,
    triggerDays: input.triggerDays,
    schedules: input.schedules,
  });
  const { runsOutOn, reorderBy } = supplyRunwayDates({
    today: input.today,
    runwayDays: input.runwayDays,
    leadDays: input.leadDays,
  });
  // Day-only, UTC: the runway dates are UTC-midnight calendar days, so a
  // UTC formatter renders the intended day in every locale. A medium
  // style stays compact and unambiguous for a push body.
  const dateFmt = new Intl.DateTimeFormat(coerceLocale(input.locale), {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  const fmt = (d: Date) => dateFmt.format(d);

  if (state === "last_dose") {
    // Final dose imminent — informational. No "reorder by" date: the
    // lead window has lapsed, so the line names only the run-out date.
    return {
      title,
      body: t("lowStockReminders.bodyLastDose", {
        medName: input.medName,
        units: input.unitsRemaining,
        runsOutOn: fmt(runsOutOn),
      }),
    };
  }

  return {
    title,
    body: t("lowStockReminders.bodyReorder", {
      medName: input.medName,
      units: input.unitsRemaining,
      runsOutOn: fmt(runsOutOn),
      reorderBy: fmt(reorderBy),
    }),
  };
}

/**
 * #2248: what the person's own minimum changes for one medication. It takes
 * the place of the built-in floor of an as-needed one, and stands beside the
 * days rule of a scheduled one.
 */
function applyOwnMinimum(
  minimumStockDoses: number | null,
  evaluation: LowStockEvaluation,
  triggerDays: number,
) {
  const { runwayDays, dosesRemaining, asNeeded } = evaluation;
  const hasOwn = minimumStockDoses !== null;
  const onDoseFloor = runwayDays === null && asNeeded;
  const byDays = runwayDays !== null && runwayDays <= triggerDays;
  return {
    decide: {
      runwayDays: onDoseFloor && !hasOwn ? dosesRemaining : runwayDays,
      triggerDays,
      belowMinimum: hasOwn
        ? isBelowMinimumStock(minimumStockDoses, dosesRemaining)
        : null,
    },
    // The dates of the days rule say more where it applies too.
    minimum: hasOwn && !byDays ? { dosesRemaining, minimumStockDoses } : null,
    // Null: told for the person's own minimum alone.
    stampedThreshold: onDoseFloor || byDays ? triggerDays : null,
  };
}

/** Pinned wide-event meta shape for `.notified` / `.skipped` entries. */
interface LowStockEventMeta {
  user_id: string;
  medication_id: string;
  runway_days: number | null;
  threshold_days: number;
  doses_remaining: number;
  units_remaining: number;
  expired_units: number;
  /** The person's own minimum in doses, where one is set (#2248). */
  minimum_doses: number | null;
  reason?: "already_notified" | "no_runway" | "no_channel";
}

/**
 * Run one medication-low-stock cron tick. Per-user work is wrapped in
 * its own try/catch so a single bad row cannot abort the rest of the
 * pass (the coach-nudge posture).
 */
export async function runMedicationLowStockTick(
  prisma: PrismaClient,
  now: Date,
  options: {
    dispatch?: typeof dispatchNotification;
  } = {},
): Promise<MedicationLowStockSummary> {
  const dispatchImpl = options.dispatch ?? dispatchNotification;

  const summary: MedicationLowStockSummary = {
    usersScanned: 0,
    skippedThresholdOff: 0,
    skippedModuleDisabled: 0,
    skippedCourseEnded: 0,
    medicationsEvaluated: 0,
    notified: 0,
    rearmed: 0,
    skippedAlreadyNotified: 0,
    skippedAboveThreshold: 0,
    skippedNoRunway: 0,
    skippedNoChannel: 0,
    failed: 0,
  };

  const notifiedMeta: LowStockEventMeta[] = [];
  const skippedMeta: LowStockEventMeta[] = [];

  // Only users who own at least one watched medication are candidates.
  const users = await prisma.user.findMany({
    where: activeAccount({ medications: { some: WATCHED_MEDICATION_WHERE } }),
    select: { id: true, locale: true, timezone: true, notificationPrefs: true },
  });

  for (const user of users) {
    if (!isLocalHour(now, user.timezone, MEDICATION_LOW_STOCK_LOCAL_HOUR)) {
      continue;
    }
    summary.usersScanned += 1;
    try {
      // `null` = the alert is off; the stamps stay as they are.
      const thresholdDays = resolveLowStockRunwayDays(user.notificationPrefs);
      if (thresholdDays === null) {
        summary.skippedThresholdOff += 1;
        continue;
      }
      // After the threshold: read only for users the alert is on for.
      if (!(await isModuleEnabled(user.id, "medications"))) {
        summary.skippedModuleDisabled += 1;
        continue;
      }

      const medications = await prisma.medication.findMany({
        where: { userId: user.id, ...WATCHED_MEDICATION_WHERE },
        select: {
          id: true,
          name: true,
          asNeeded: true,
          dose: true,
          unitsPerDose: true,
          // v1.17.0 — reorder lead override; null = the user-level default.
          reorderLeadDays: true,
          minimumStockDoses: true,
          lowStockNotifiedAt: true,
          lowStockNotifiedThresholdDays: true,
          ...MEDICATION_WINDOW_SELECT,
          inventoryItems: {
            select: { state: true, unitsTotal: true, unitsRemaining: true },
          },
          schedules: {
            select: {
              windowStart: true,
              daysOfWeek: true,
              timesOfDay: true,
              rrule: true,
              rollingIntervalDays: true,
              // v1.37.19 — per-slot units feed the slot-aware burn rate.
              unitsPerDose: true,
              // PRN consumes nothing on a cadence, CYCLIC in its "on" weeks.
              scheduleType: true,
              cyclicOnWeeks: true,
              cyclicOffWeeks: true,
            },
          },
        },
      });

      const timeZone = user.timezone || DEFAULT_TIMEZONE;
      for (const med of medications) {
        // Nothing consumes the stock of an ended course (the query: switch on).
        if (!isMedicationActiveAt({ ...med, active: true }, now, timeZone)) {
          summary.skippedCourseEnded += 1;
          continue;
        }
        summary.medicationsEvaluated += 1;

        const runwaySchedules = consumingSchedules(med);

        const evaluation = evaluateMedicationRunway(
          // v1.16.12 — Decimal columns → JS numbers for the runway math.
          med.inventoryItems.map((it) => ({
            state: it.state,
            unitsTotal: Number(it.unitsTotal),
            unitsRemaining: Number(it.unitsRemaining),
          })),
          Number(med.unitsPerDose),
          runwaySchedules,
          med.asNeeded,
        );

        // v1.17.0 — effective reorder lead (per-med override beats the
        // user default) widens the bare runway floor by lead + one
        // dose-interval so the alert lands before the last dose. The
        // trigger never shrinks below the user's `lowStockRunwayDays`.
        const leadDays = resolveReorderLeadDays(
          user.notificationPrefs,
          med.reorderLeadDays,
        );
        // An as-needed medication has no runway in days: it crosses on the
        // dose floor, and the same stamp records that floor.
        const asNeeded = evaluation.runwayDays === null && evaluation.asNeeded;
        const triggerDays = asNeeded
          ? AS_NEEDED_LOW_STOCK_DOSES
          : lowStockTriggerDays({
              lowStockRunwayDays: thresholdDays,
              leadDays,
              schedules: runwaySchedules,
            });

        const { minimumStockDoses } = med;
        const rules = applyOwnMinimum(
          minimumStockDoses,
          evaluation,
          triggerDays,
        );
        const decision = decideLowStockAction({
          ...rules.decide,
          notifiedAt: med.lowStockNotifiedAt,
          notifiedThresholdDays: med.lowStockNotifiedThresholdDays,
        });

        const meta: LowStockEventMeta = {
          user_id: user.id,
          medication_id: med.id,
          runway_days: evaluation.runwayDays,
          // The effective trigger (post lead + cadence widening), so the
          // wide event reflects the threshold the crossing fired against.
          threshold_days: triggerDays,
          doses_remaining: evaluation.dosesRemaining,
          units_remaining: evaluation.unitsRemaining,
          expired_units: evaluation.expiredUnits,
          minimum_doses: minimumStockDoses,
        };

        switch (decision) {
          case "skip_no_runway":
            summary.skippedNoRunway += 1;
            skippedMeta.push({ ...meta, reason: "no_runway" });
            break;
          case "skip_above_threshold":
            summary.skippedAboveThreshold += 1;
            break;
          case "skip_already_notified":
            summary.skippedAlreadyNotified += 1;
            skippedMeta.push({ ...meta, reason: "already_notified" });
            break;
          case "rearm":
            await prisma.medication.update({
              where: { id: med.id },
              data: {
                lowStockNotifiedAt: null,
                lowStockNotifiedThresholdDays: null,
              },
            });
            summary.rearmed += 1;
            break;
          case "notify": {
            const payload = {
              medName: med.name,
              runwayDays: evaluation.runwayDays ?? 0,
              unitsRemaining: evaluation.unitsRemaining,
              expiredUnits: evaluation.expiredUnits,
              leadDays,
              triggerDays,
              schedules: runwaySchedules,
              today: now,
              asNeeded,
              minimum: rules.minimum,
            };
            const renderForRecipient = (locale: Locale | null) => {
              const { title, body } = buildLowStockPayload({
                locale,
                ...payload,
              });
              return { title, message: body };
            };
            const outcome = await dispatchImpl({
              eventType: "MEDICATION_LOW_STOCK",
              userId: user.id,
              ...renderForRecipient(await resolveJobLocale(user.locale)),
              renderForRecipient,
              metadata: {
                scheduledAt: now.toISOString(),
                medicationId: med.id,
                runwayDays: evaluation.runwayDays,
                thresholdDays,
                // v1.17.0 — the effective trigger + reorder lead so the
                // client can render the same dates the push body names.
                // An as-needed medication has no trigger in days; it
                // crossed the dose floor instead.
                triggerDays: asNeeded ? null : triggerDays,
                asNeeded,
                leadDays,
                unitsRemaining: evaluation.unitsRemaining,
                dosesRemaining: evaluation.dosesRemaining,
                // Stock the user physically holds but that was declared
                // unusable. The client shows it so "0 left" never reads
                // as "you never had any".
                expiredUnits: evaluation.expiredUnits,
                // Deep link — the web-push sender threads this into
                // the service-worker payload's click target. Lands on
                // the detail page's Bestand (supply) tab, the surface
                // the alert is about.
                url: `/medications/${med.id}?tab=supply`,
              },
            });
            if (!outcome.dispatched) {
              // No channel succeeded — leave the stamp clear so the
              // next daily tick retries the crossing.
              summary.skippedNoChannel += 1;
              skippedMeta.push({ ...meta, reason: "no_channel" });
              break;
            }
            await prisma.medication.update({
              where: { id: med.id },
              data: {
                lowStockNotifiedAt: now,
                // v1.17.0 — stamp the EFFECTIVE trigger so a later change
                // to the user threshold OR the reorder lead re-arms the
                // medication (the decision compares against this value).
                lowStockNotifiedThresholdDays: rules.stampedThreshold,
              },
            });
            summary.notified += 1;
            notifiedMeta.push(meta);
            break;
          }
        }
      }
    } catch (err: unknown) {
      summary.failed += 1;
      const message = err instanceof Error ? err.message : String(err);
      getEvent()?.addWarning(
        `medication-low-stock per-user pass failed for ${user.id}: ${message}`,
      );
    }
  }

  // Wide events — pinned meta shape (see `LowStockEventMeta`), one
  // entry per medication, emitted once per tick.
  if (notifiedMeta.length > 0) {
    annotate({
      meta: { "medication.inventory.low_stock.notified": notifiedMeta },
    });
  }
  if (skippedMeta.length > 0) {
    annotate({
      meta: { "medication.inventory.low_stock.skipped": skippedMeta },
    });
  }

  return summary;
}
