/**
 * `fetch metric:<source>` and `fetch domain:<name>`: the rows of the data
 * inventory `search` lists, each answered by the tool the row names.
 *
 * ChatGPT in its default mode can call `search` and `fetch` only, so what they
 * leave out does not exist there. A metric used to come back as "data is
 * available" without a figure, and a domain without a metric of its own
 * (sleep, glucose, workouts, adherence) as not found. Every row resolves here
 * now, and one that holds measured values quotes them with unit and day.
 */
import { publishedRangeApplies } from "@/lib/analytics/classifications";
import { prisma } from "@/lib/db";
import { aggregationKind } from "@/lib/ai/coach/results/chart-spec";
import { referenceBandSentence } from "@/lib/ai/coach/reference-grounding";
import { TYPE_TO_REFERENCE_METRIC } from "@/lib/ai/coach/snapshot-blocks/value-series-blocks";
import { COACH_SOURCE_MEASUREMENT_TYPES } from "@/lib/ai/coach/source-measurement-types";
import { executeCoachTool } from "@/lib/ai/coach/tools/executor";
import type { InventoryEntry } from "@/lib/ai/coach/tools/inventory";
import { COACH_SOURCE_DOMAIN_LABEL } from "@/lib/ai/coach/tools/source-keys";
import type { CoachScopeSource } from "@/lib/ai/coach/types";
import { resolveUnitPreferences } from "@/lib/measurements/display-transform";
import { buildMcpDataInventory } from "@/lib/mcp/data-inventory";
import type { FetchResult } from "@/lib/mcp/record-search";
import { ownValue } from "@/lib/own-key";
import { ageInYears } from "@/lib/tz/date-only";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { userDayKey } from "@/lib/tz/format";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import { plainLabText } from "./render/citation-text";
import {
  adherenceText,
  cycleText,
  environmentText,
  glucoseText,
  illnessText,
  labListText,
  metricText,
  patternsText,
  workoutsText,
} from "./render/domain-text";

/**
 * The published band beside a metric's figures. BMI is left without one: its
 * adult cut-offs do not grade a child or a pregnancy, and this answer does not
 * know which it is speaking of. So is blood pressure, a pair the reference
 * table holds one side of, with an optimal band the app does not grade by.
 * Under 18 an adult band is left out (`publishedRangeApplies`).
 */
async function bandFor(
  userId: string,
  source: CoachScopeSource,
): Promise<string | null> {
  const types = COACH_SOURCE_MEASUREMENT_TYPES[source];
  const metric =
    types?.length === 1 ? TYPE_TO_REFERENCE_METRIC[types[0]] : undefined;
  if (!metric || metric === "BMI") return null;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      unitPreference: true,
      glucoseUnit: true,
      dateOfBirth: true,
      timezone: true,
    },
  });
  const age = ageInYears(user?.dateOfBirth, user?.timezone ?? DEFAULT_TIMEZONE);
  if (!publishedRangeApplies(metric, age)) return null;
  return referenceBandSentence(metric, resolveUnitPreferences(user ?? {}));
}

/** A source's latest day and 30-day mean, in the person's units and days. */
async function sourceText(
  userId: string,
  source: CoachScopeSource,
  label: string,
): Promise<{ text: string; result: { present: boolean; reason?: string } }> {
  const result = await executeCoachTool({
    userId,
    name: "get_metric_table",
    rawArguments: JSON.stringify({
      metric: source,
      window: "last30days",
      granularity: "day",
    }),
  });
  const [timezone, band] = await Promise.all([
    resolveUserTimezone(userId),
    result.present ? bandFor(userId, source) : null,
  ]);
  return {
    result,
    text: metricText(label, result, {
      total: aggregationKind(source) === "total",
      today: userDayKey(new Date(), timezone),
      ...(source === "mood" ? { scale: "of 5" } : {}),
      band,
    }),
  };
}

const miss = (result: { present: boolean; reason?: string }) =>
  result.present ? {} : { present: false, reason: result.reason ?? "no_data" };

/**
 * The sources the metric table leaves to a tool of their own, by the inventory
 * row that answers for them: `metric:glucose` read "no data" beside a full
 * glucose panel.
 */
const ROW_OF_SOURCE: Readonly<Record<string, string>> = {
  glucose: "glucose",
  workouts: "workouts & training",
  compliance: "medication compliance",
};

/** `fetch metric:<source>` for a source the Coach and the charts read. */
export async function fetchMetricSource(
  userId: string,
  id: string,
  rid: string,
  origin: string,
): Promise<FetchResult> {
  const row = ownValue(ROW_OF_SOURCE, rid);
  const hit = row ? await fetchDomain(userId, id, row, origin) : null;
  if (hit) return hit;
  const label = COACH_SOURCE_DOMAIN_LABEL[rid as CoachScopeSource] ?? rid;
  const { text, result } = await sourceText(
    userId,
    rid as CoachScopeSource,
    label,
  );
  return {
    id,
    title: label,
    text,
    // The metric page deep-link; the insights surface renders the series.
    url: `${origin}/insights?metric=${encodeURIComponent(rid)}`,
    metadata: { type: "metric", metric: rid, ...miss(result) },
  };
}

/** The answer of an inventory row, from the tool the row names. */
async function domainText(
  userId: string,
  { tool, domain }: InventoryEntry,
): Promise<{ text: string; result: { present: boolean; reason?: string } }> {
  if (tool === "get_sleep") return sourceText(userId, "sleep", domain);
  const result = await executeCoachTool({
    userId,
    name: tool,
    rawArguments: "{}",
  });
  switch (tool) {
    case "get_glucose_panel":
      return { result, text: glucoseText(domain, result) };
    case "get_workouts":
      return { result, text: workoutsText(domain, result) };
    case "get_medication_compliance":
      return { result, text: adherenceText(domain, result) };
    case "get_cycle":
      return { result, text: cycleText(domain, result) };
    case "get_illness_recovery":
      return { result, text: illnessText(domain, result) };
    case "get_correlations":
      return { result, text: patternsText(domain, result) };
    case "get_environment":
      return { result, text: environmentText(domain, result) };
    default: {
      const timezone = await resolveUserTimezone(userId);
      return {
        result,
        text: labListText(domain, result, (reading) =>
          plainLabText(reading, timezone),
        ),
      };
    }
  }
}

/**
 * `fetch domain:<name>`: the inventory row of that name, or null when the
 * account's inventory has none (never listed, or its module is off).
 */
export async function fetchDomain(
  userId: string,
  id: string,
  rid: string,
  origin: string,
): Promise<FetchResult | null> {
  const { entries } = await buildMcpDataInventory(userId, {
    availability: false,
  });
  const asked = rid.trim().toLowerCase();
  const entry = entries.find((e) => e.domain.toLowerCase() === asked);
  // The day row names a tool that takes a date, not a record.
  if (!entry || entry.tool === "get_day") return null;
  if (entry.metric) return fetchMetricSource(userId, id, entry.metric, origin);
  const { text, result } = await domainText(userId, entry);
  return {
    id,
    title: entry.domain,
    text,
    url: `${origin}/insights`,
    metadata: { type: "domain", tool: entry.tool, ...miss(result) },
  };
}
