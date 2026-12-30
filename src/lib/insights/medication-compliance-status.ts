import { instructionLocale } from "@/lib/ai/prompts/output-language";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { loadUserWeekStart } from "@/lib/user-format-preferences";
import type { IsoWeekday } from "@/lib/week-start";
import {
  getMedicationComplianceSystemPrompt,
  getMedicationComplianceUserPrompt,
} from "@/lib/ai/prompts/medication-compliance";
import { dailyComplianceRatesFromLedger } from "@/lib/analytics/compliance";
import { shownRate } from "@/lib/medications/shown-adherence";
import {
  readAdherence,
  readDosedMedications,
  type DosedMedication,
  type MedicationAdherence,
} from "@/lib/medications/adherence";
import { getMedicationCategories } from "@/lib/medication-category";
import { sanitizeForPrompt } from "@/lib/insights/sanitize";
import { getNoKeyMedicationComplianceStatusText } from "@/lib/insights/no-key-fallbacks";
import { applyPayloadBudget } from "@/lib/insights/bucket-series";
import { buildGradedSeriesFromPoints } from "@/lib/insights/graded-series";
import { buildMetricSignal } from "@/lib/insights/metric-signal";
import {
  normalizeSummaryText,
  round,
  type SupportedLocale,
} from "@/lib/insights/status-shared";
import {
  readFreshStatusItems,
  refreshUnchangedStatusItems,
  writeStatusNote,
} from "@/lib/insights/status-cache";
import { returnTimeoutFallback } from "@/lib/insights/timeout-fallback";
import {
  runPreparedStatusCard,
  type PreparedStatusCard,
} from "@/lib/insights/status-card-generation";
import {
  coverageSpan,
  prepareStatusCard,
  type ServedBuild,
  type StatusCardBuild,
  type StatusCardContext,
  type StatusCardOptions,
  type StatusCardPlugin,
  type StatusNoteCodec,
} from "@/lib/insights/status-pipeline";
import { estimateDailyDoseCount } from "@/lib/medications/supply-runway";

// 360 daily days + 24 monthly windows ≈ 1080 days of intake history.
const COMPLIANCE_HISTORY_DAYS = 360 + 24 * 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

interface MedicationSummaryItem {
  medicationId: string;
  text: string;
}

/** The stored per-medication lines, keeping only well-formed entries. */
function parseMedicationItems(items: unknown[]): MedicationSummaryItem[] {
  return items.filter(
    (entry): entry is MedicationSummaryItem =>
      typeof (entry as MedicationSummaryItem | null)?.medicationId ===
        "string" &&
      typeof (entry as MedicationSummaryItem | null)?.text === "string" &&
      (entry as MedicationSummaryItem).text.trim().length > 0,
  );
}

/**
 * The richer compliance result envelope (`summary` + per-medication
 * `medications`) the cards read — distinct from the standard `text`-only
 * status result. It flows through the shared `PreparedStatusCard` union via
 * the open index signature on `StatusCardResult`.
 */
type MedicationComplianceResult = {
  hasProvider: boolean;
  summary: string | null;
  medications: MedicationSummaryItem[];
  cached: boolean;
  updatedAt: string | null;
  preparing?: boolean;
  revalidating?: boolean;
};

/**
 * Public entry — unchanged signature. Prepares the card then runs ONE
 * completion through the shared single-card path when the LLM is still
 * needed (v1.18.7 HIGH-1).
 */
export async function generateMedicationComplianceStatusForUser(
  userId: string,
  options?: StatusCardOptions,
): Promise<MedicationComplianceResult> {
  const prepared = await prepareMedicationComplianceStatusForUser(
    userId,
    options,
  );
  const result = await runPreparedStatusCard(prepared);
  return result as unknown as MedicationComplianceResult;
}

/**
 * Everything up to (not including) the provider call, through the shared
 * status pipeline (`status-pipeline.ts`). Carries the richer
 * `{ summary, medications }` result through its own note codec.
 */
export function prepareMedicationComplianceStatusForUser(
  userId: string,
  options?: StatusCardOptions,
): Promise<PreparedStatusCard> {
  return prepareStatusCard(MEDICATION_COMPLIANCE_STATUS_CARD, userId, options);
}

/**
 * This card stores per-medication lines next to its summary, so it reads and
 * re-dates its note through the items variants of the shared readers, and
 * its result carries the lines as `medications`.
 */
const medicationComplianceCodec: StatusNoteCodec<
  MedicationComplianceResult,
  MedicationSummaryItem[]
> = {
  async readFresh(ctx) {
    if (ctx.force) return null;
    const cached = await readFreshStatusItems({
      userId: ctx.userId,
      cacheAction: ctx.cacheAction,
      todayKey: ctx.todayKey,
    });
    if (!cached || !Array.isArray(cached.items)) return null;
    return {
      hasProvider: true,
      summary: cached.text,
      medications: parseMedicationItems(cached.items),
      cached: true,
      updatedAt: cached.updatedAt,
    };
  },
  async refreshUnchanged(ctx, snapshotHash) {
    const unchanged = await refreshUnchangedStatusItems({
      userId: ctx.userId,
      cacheAction: ctx.cacheAction,
      todayKey: ctx.todayKey,
      snapshotHash,
    });
    if (!unchanged || !Array.isArray(unchanged.items)) return null;
    return {
      hasProvider: true,
      summary: unchanged.text,
      medications: parseMedicationItems(unchanged.items),
      cached: true,
      updatedAt: unchanged.updatedAt,
    };
  },
  readOnly(outcome, unavailableText) {
    // Unavailable for any reason: the deterministic line, no enqueue.
    // `hasProvider` is provider presence only.
    if (outcome.kind === "unavailable") {
      return {
        hasProvider: outcome.hasProvider,
        summary: unavailableText,
        medications: [],
        cached: true,
        updatedAt: null,
      };
    }
    // Stale-while-revalidate: serve the last good narrative (if any) while
    // the worker re-warms; only show the empty preparing skeleton when none
    // was ever produced.
    return {
      hasProvider: true,
      summary: outcome.lastGood?.text ?? null,
      medications: [],
      cached: outcome.lastGood !== null,
      updatedAt: outcome.lastGood?.updatedAt ?? null,
      preparing: outcome.lastGood === null,
      revalidating: outcome.revalidating,
    };
  },
  noProvider(text) {
    return {
      hasProvider: false,
      summary: text,
      medications: [],
      cached: true,
      updatedAt: null,
    };
  },
  fallback(ctx, reason, stubText, medicationSummaries) {
    // Transient miss or a withheld reply — write the short-TTL negative stub
    // (so the read-only route does not re-enqueue while the provider is
    // degraded) and serve the fallback for this render without persisting an
    // assessment. A withheld reply still renders the per-medication rows.
    returnTimeoutFallback({
      cacheAction: ctx.cacheAction,
      reason,
      userId: ctx.userId,
      todayKey: ctx.todayKey,
      stubText,
    });
    return {
      hasProvider: true,
      summary: stubText,
      medications: reason === "screened" ? medicationSummaries : [],
      cached: true,
      updatedAt: null,
    };
  },
  async persist(ctx, summary, hashes, medicationSummaries) {
    // The compliance prompt returns a single `{ summary }` envelope — it
    // does not emit per-medication text. The per-medication cards carry a
    // placeholder so the UI surfaces a row per active medication; the
    // overall `summary` is the model-authored assessment.
    const generatedAt = await writeStatusNote({
      userId: ctx.userId,
      cacheAction: ctx.cacheAction,
      todayKey: ctx.todayKey,
      text: summary,
      items: medicationSummaries,
      snapshotHash: hashes.snapshotHash,
      deletionMark: ctx.deletionMark,
    });
    if (generatedAt === null) return null;
    return {
      hasProvider: true,
      summary,
      medications: medicationSummaries,
      cached: false,
      updatedAt: generatedAt.toISOString(),
    };
  },
};

/**
 * The adherence snapshot: one block per active, scheduled medication with
 * its compliance, streak and per-day series, and the overall averages.
 */
async function buildMedicationComplianceSnapshot(
  ctx: StatusCardContext,
): Promise<
  | StatusCardBuild<MedicationSummaryItem[]>
  | ServedBuild<MedicationComplianceResult>
> {
  const { userId, locale, userTz, todayKey } = ctx;
  const medications = await readDosedMedications(userId);

  if (medications.length === 0) {
    return {
      phase: "served",
      result: {
        hasProvider: true,
        summary:
          locale === "de"
            ? "Aktuell sind keine aktiven Medikamente hinterlegt."
            : "There are currently no active medications configured.",
        medications: [],
        cached: true,
        updatedAt: null,
      },
    };
  }

  const categoryMap = await getMedicationCategories(
    medications.map((medication) => medication.id),
  );

  const now = new Date();
  // v1.4.6 widens the audit window to ~3 years so the bucketed payload
  // has both daily (last 360 days) and monthly (months 12-36) coverage.
  const rangeStart = new Date(
    now.getTime() - COMPLIANCE_HISTORY_DAYS * MS_PER_DAY,
  );

  const adherence = await readAdherence({
    userId,
    userTz,
    now,
    medications,
    since: rangeStart,
  });
  const eventTimes = [...adherence.values()]
    .flatMap((a) => a.events)
    .map((e) => e.scheduledFor.getTime())
    .sort((a, b) => a - b);

  const weekStart = await loadUserWeekStart(userId);
  const medicationSnapshots = medications.map((medication) =>
    medicationSnapshot({
      medication,
      adherence: adherence.get(medication.id)!,
      categoryMap,
      now,
      userTz,
      weekStart,
      locale,
    }),
  );

  // Over the medications with something to score, so one without a due dose
  // neither lifts the average nor stands in for it.
  const average = (rates: ReadonlyArray<number | null>): number | null => {
    const scored = rates.filter((rate) => rate !== null);
    return scored.length > 0
      ? round(scored.reduce((sum, rate) => sum + rate, 0) / scored.length, 1)
      : null;
  };

  const { totalSpanDays, newestDaysAgo: newestMeasurementDaysAgo } =
    coverageSpan(
      eventTimes.length > 0 ? new Date(eventTimes[0]) : null,
      eventTimes.length > 0
        ? new Date(eventTimes[eventTimes.length - 1])
        : null,
    );

  const snapshot = {
    locale,
    generatedForDay: todayKey,
    focus: "medication_compliance",
    dataCoverage: {
      totalMeasurements: eventTimes.length,
      totalSpanDays,
      newestMeasurementDaysAgo,
    },
    overall: {
      medicationCount: medicationSnapshots.length,
      averageCompliance30: average(
        medicationSnapshots.map((m) => m.compliance30),
      ),
      averageCompliance7: average(
        medicationSnapshots.map((m) => m.compliance7),
      ),
    },
    medications: medicationSnapshots,
  };

  return {
    snapshot,
    hasData: true,
    finish: () => ({
      // Adherence spans multiple medications with no single card-level graded
      // mean to band, so the steady-run signal is left to the previous-context
      // comparison (repeatCount 0) and there is no measurement discovery
      // channel (relations empty); the variety lead + data-strength carry the
      // rotation.
      context: {
        repeatCount: 0,
        points: eventTimes.length,
        newestDaysAgo: newestMeasurementDaysAgo,
        relationsFor: null,
      },
      fallbackText: getNoKeyMedicationComplianceStatusText(locale),
      prompts: (snapshotJson, context) => ({
        systemPrompt: getMedicationComplianceSystemPrompt(locale),
        userPrompt: getMedicationComplianceUserPrompt(
          snapshotJson,
          todayKey,
          locale,
          context.previousContextBlock,
          context.assessmentContextBlock,
          context.openerHint,
        ),
      }),
      detail: medicationPlaceholderLines(medicationSnapshots, locale),
    }),
  };
}

/** One medication's block in the adherence snapshot. */
function medicationSnapshot(args: {
  medication: DosedMedication;
  adherence: MedicationAdherence;
  categoryMap: Record<string, string>;
  now: Date;
  userTz: string;
  weekStart: IsoWeekday;
  locale: SupportedLocale;
}) {
  const { medication, adherence, categoryMap, now, userTz, locale } = args;
  const { compliance7, compliance30 } = adherence;

  // The days the plan expected a dose on, each with the rate of its own
  // doses: the ledger the two windows above are tallied from.
  const perDayRecords = dailyComplianceRatesFromLedger(
    adherence.ledgerRows,
    userTz,
  ).map((day) => ({
    measuredAt: day.date,
    value: round(day.rate, 1),
  }));

  // `applyPayloadBudget` gives the latest-day focus; the compact
  // graded series is what reaches the prompt.
  const dailyBudgeted = applyPayloadBudget(perDayRecords, {
    now,
    tz: userTz,
  });
  const dailySeries = buildGradedSeriesFromPoints(
    perDayRecords,
    now,
    userTz,
    args.weekStart,
  );
  const latestDay = dailyBudgeted.daily[0] ?? null;

  // v1.18.10 — the finished recent-vs-baseline adherence comparison
  // + normal-swing verdict, computed from the canonical per-day rate series
  // so the model states the trend rather than deriving it. The compliance %
  // itself stays server-computed (compliance7/30 above); this adds only the
  // trend signal. Adherence reads higher-better; the band is 0–100%.
  const signal = buildMetricSignal({
    metric:
      instructionLocale(locale) === "en"
        ? `adherence for ${sanitizeForPrompt(medication.name)}`
        : `Therapietreue für ${sanitizeForPrompt(medication.name)}`,
    unit: "%",
    direction: "higher-better",
    graded: dailySeries,
    // Recency is surfaced separately via dataCoverage.newestMeasurementDaysAgo
    // (computed after this map); the per-med signal leaves it null.
    newestDaysAgo: null,
  });

  return {
    medicationId: medication.id,
    name: sanitizeForPrompt(medication.name),
    dose: sanitizeForPrompt(medication.dose, 50),
    category: categoryMap[medication.id] ?? "OTHER",
    // Doses a day under the cadence, not the number of schedule rows.
    schedulesPerDay: round(estimateDailyDoseCount(medication.schedules), 2),
    compliance7: shownRate(compliance7),
    compliance30: shownRate(compliance30),
    streak: compliance7.streak,
    taken7: compliance7.taken,
    skipped7: compliance7.skipped,
    missed7: compliance7.missed,
    ...(signal ? { signal } : {}),
    dailySeries,
    latestDay,
  };
}

/**
 * The per-medication placeholder rows the UI surfaces alongside the
 * model-authored overall `summary`; the model's compliance prompt returns
 * only the single `{ summary }` envelope.
 */
function medicationPlaceholderLines(
  medicationSnapshots: ReadonlyArray<{ medicationId: string; name: string }>,
  locale: SupportedLocale,
): MedicationSummaryItem[] {
  const { t } = getServerTranslator(locale);
  return medicationSnapshots.map((medication) => ({
    medicationId: medication.medicationId,
    text: normalizeSummaryText(
      t("serverText.medicationNotYetRated", { name: medication.name }),
    ),
  }));
}

const MEDICATION_COMPLIANCE_STATUS_CARD: StatusCardPlugin<
  MedicationComplianceResult,
  MedicationSummaryItem[]
> = {
  scope: "medication-compliance",
  codec: medicationComplianceCodec,
  unavailableText: (locale) => getNoKeyMedicationComplianceStatusText(locale),
  emptyMessage:
    "Medication-compliance-status summary was empty after normalization",
  build: buildMedicationComplianceSnapshot,
};
