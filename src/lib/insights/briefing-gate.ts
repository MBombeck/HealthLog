/**
 * The one gate a briefing reply passes before it may be stored, shared by the
 * on-demand generation (`briefing-request/`) and the background one
 * (`comprehensive-steps.ts`): the reply's parse with one corrective retry for
 * its shape, then the number check with one corrective retry, and the
 * previous briefing in place of one that still fails it.
 *
 * Each path brings its own provider call (`BriefingRetry`), since the two
 * differ in what they send (the on-demand retries reason no further, the
 * background ones carry the run's abort signal), and maps the outcome onto
 * its own result. What passes, what is retried and what is discarded is
 * decided here once.
 */
import {
  buildBriefingGroundingCorrection,
  findUngroundedBriefingNumbers,
  readBriefingBlock,
} from "@/lib/ai/briefing-grounding";
import {
  briefingRequiredFor,
  previousRenderableBriefing,
} from "@/lib/ai/briefing-blocks";
import { buildRetryCorrectionMessage } from "@/lib/ai/retry-correction";
import type { RunRawWithFallbackResult } from "@/lib/ai/provider-runner";
import type { Locale } from "@/lib/i18n/config";
import type { AggregatedFeatures } from "@/lib/insights/features";
import {
  parseInsightReply,
  type ParsedInsight,
  type ParsedReply,
} from "@/lib/insights/insight-reply";
import { annotate } from "@/lib/logging/context";

export type BriefingRetryStage = "json-retry" | "grounding-retry";

/** One corrective provider call: the first prompt plus `correction`. */
export type BriefingRetry = (
  correction: string,
  stage: BriefingRetryStage,
) => Promise<RunRawWithFallbackResult>;

type Reply = RunRawWithFallbackResult["result"];

/** What the prompt handed the model, which the gate grades against. */
export interface BriefingGateInputs {
  features: AggregatedFeatures;
  /** Any further server-computed section of the prompt (the comparison). */
  groundingExtra: unknown;
  locale: Locale;
}

export type ReplyMiss = Extract<ParsedReply, { ok: false }>;

export type RepairedReply =
  | {
      ok: true;
      insights: ParsedInsight;
      result: Reply;
      workingProviderType: string;
      /** The reply needed the corrective retry to pass. */
      retried: boolean;
    }
  | {
      ok: false;
      miss: ReplyMiss;
      result: Reply;
      workingProviderType: string;
      /** The corrective call itself failed; null when it answered. */
      retryError: unknown;
      retried: boolean;
    };

function replyCorrection(miss: ReplyMiss): string {
  return miss.reason === "invalid-json"
    ? buildRetryCorrectionMessage(
        "Response was not valid JSON",
        "The previous reply could not be parsed as a JSON object.",
      )
    : buildRetryCorrectionMessage(
        "The dailyBriefing block did not match its schema",
        `${miss.issues.join("; ")}. dailyBriefing needs a non-empty "paragraph", "keyFindings" (0-5 rows) and optional "signalsOfDay" (0-3 rows); every row carries "delta" (a string or null) and a "sourceMetric" from the listed enum.`,
      );
}

/**
 * Parse the reply and run the commit gate on it, with one corrective retry
 * when it is not JSON or its briefing cannot be rendered.
 */
export async function parseOrRepairBriefingReply(args: {
  first: { result: Reply; workingProviderType: string };
  inputs: BriefingGateInputs;
  retry: BriefingRetry;
}): Promise<RepairedReply> {
  const { inputs, retry } = args;
  const { locale } = inputs;
  const gate = {
    briefingRequired: briefingRequiredFor(inputs.features.signalsOfDay),
    locale,
  };
  let { result, workingProviderType } = args.first;
  let parsed = parseInsightReply(result.content, gate);
  if (!parsed.ok) {
    const miss = parsed;
    // A reply the token ceiling cut off would be cut off again under the same
    // ceiling, so it gets no correction pass.
    if (result.finishReason === "length") {
      return {
        ok: false,
        miss,
        result,
        workingProviderType,
        retryError: null,
        retried: false,
      };
    }
    annotate({
      action: {
        name:
          miss.reason === "invalid-json"
            ? "insights.generate.json_retry"
            : "insights.generate.briefing_schema_retry",
      },
      meta: { locale, issueCount: miss.issues.length },
    });
    try {
      const repaired = await retry(replyCorrection(miss), "json-retry");
      result = repaired.result;
      workingProviderType = repaired.workingProvider.providerType;
    } catch (retryError) {
      return {
        ok: false,
        miss,
        result,
        workingProviderType,
        retryError,
        retried: true,
      };
    }
    parsed = parseInsightReply(result.content, gate);
    if (!parsed.ok) {
      return {
        ok: false,
        miss: parsed,
        result,
        workingProviderType,
        retryError: null,
        retried: true,
      };
    }
  }
  if (parsed.repairs.length > 0) {
    annotate({
      action: { name: "insights.generate.briefing_repaired" },
      meta: { locale, repairs: parsed.repairs.join(",") },
    });
  }
  return {
    ok: true,
    insights: parsed.insights,
    result,
    workingProviderType,
    retried: result !== args.first.result,
  };
}

/**
 * The reply's insights when it passes the commit gate and the number check
 * alike, else null. What a corrective retry has to clear to replace a first
 * pass.
 */
export function acceptableBriefingReply(
  content: string,
  inputs: BriefingGateInputs,
): ParsedInsight | null {
  const signals = inputs.features.signalsOfDay ?? null;
  const parsed = parseInsightReply(content, {
    briefingRequired: briefingRequiredFor(signals),
    locale: inputs.locale,
  });
  if (!parsed.ok) return null;
  return ungroundedNumbers(parsed.insights, inputs).length === 0
    ? parsed.insights
    : null;
}

function ungroundedNumbers(
  insights: ParsedInsight,
  inputs: BriefingGateInputs,
) {
  return findUngroundedBriefingNumbers(
    readBriefingBlock(insights),
    inputs.features.signalsOfDay ?? null,
    inputs.features,
    inputs.groundingExtra,
    inputs.locale,
  );
}

export interface GroundedBriefingReply {
  insights: ParsedInsight;
  result: Reply;
  workingProviderType: string;
  /**
   * The briefing of this generation was discarded and no previous one could
   * stand in, so the card can say a figure could not be verified.
   */
  briefingStrippedHard: boolean;
}

/**
 * The number check over the briefing: every number it states must trace to a
 * figure the prompt handed the model. One corrective retry (none when the
 * caller passes no `retry`), then the previous briefing (or none) in place of
 * an ungrounded one. The freshly generated
 * briefing is discarded either way, whatever made the retry fail: the previous
 * briefing passed this identical gate when it was written, and a day-old
 * grounded briefing beats a vanished one.
 */
export async function groundBriefingReply(args: {
  reply: {
    insights: ParsedInsight;
    result: Reply;
    workingProviderType: string;
  };
  inputs: BriefingGateInputs;
  cachedText: string | null;
  /** Null when the caller has no call left to spend on a correction. */
  retry: BriefingRetry | null;
}): Promise<GroundedBriefingReply> {
  const { inputs, retry } = args;
  const { locale } = inputs;
  const { insights, result, workingProviderType } = args.reply;
  let ungroundedCount = ungroundedNumbers(insights, inputs).length;
  if (ungroundedCount === 0) {
    return {
      insights,
      result,
      workingProviderType,
      briefingStrippedHard: false,
    };
  }
  let retryFailure: "content" | "transport" | "not-retried" = "not-retried";
  if (retry) {
    annotate({
      action: { name: "insights.generate.briefing_grounding_retry" },
      meta: { locale, ungroundedCount },
    });
    retryFailure = "content";
    try {
      const corrected = await retry(
        buildBriefingGroundingCorrection(ungroundedNumbers(insights, inputs)),
        "grounding-retry",
      );
      const accepted = acceptableBriefingReply(
        corrected.result.content,
        inputs,
      );
      if (accepted) {
        return {
          insights: accepted,
          result: corrected.result,
          workingProviderType: corrected.workingProvider.providerType,
          briefingStrippedHard: false,
        };
      }
      const parsed = parseInsightReply(corrected.result.content, {
        briefingRequired: briefingRequiredFor(inputs.features.signalsOfDay),
        locale,
      });
      if (parsed.ok) {
        ungroundedCount = ungroundedNumbers(parsed.insights, inputs).length;
      }
    } catch {
      // The day's ceiling refused the correction pass, or the provider
      // failed it. An ungrounded figure is never persisted either way.
      retryFailure = "transport";
    }
  }
  const fallbackBriefing = previousRenderableBriefing(args.cachedText);
  if (insights && typeof insights === "object") {
    (insights as Record<string, unknown>).dailyBriefing = fallbackBriefing;
  }
  annotate({
    action: { name: "insights.generate.briefing_grounding_stripped" },
    meta: {
      locale,
      ungroundedCount,
      retryFailure,
      briefing_fallback:
        fallbackBriefing != null ? "previous-cached" : "stripped",
    },
  });
  return {
    insights,
    result,
    workingProviderType,
    briefingStrippedHard: fallbackBriefing == null,
  };
}
