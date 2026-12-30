/**
 * An on-demand briefing generation, from the resolved provider chain to the
 * committed payload. The route owns authentication, the capability gate,
 * the body, the hourly quota and the status of every refusal.
 */
import type { ProviderChainResolved } from "@/lib/ai/provider-runner";
import {
  assertConsentForChain,
  ConsentRequiredError,
} from "@/lib/ai/consent-guard";
import { resolveProviderChain } from "@/lib/ai/provider";
import { recordBriefingFailure } from "@/lib/insights/briefing-failure-marker";
import {
  groundBriefingReply,
  parseOrRepairBriefingReply,
  type BriefingRetry,
  type RepairedReply,
} from "@/lib/insights/briefing-gate";
import { BriefingBudgetExceededError } from "@/lib/insights/briefing-provider";
import { annotate } from "@/lib/logging/context";

import { commitBriefing } from "./commit";
import {
  runBriefingCall,
  runFirstCompletion,
  type BriefingCall,
} from "./completion";
import type { BriefingRefusal, GenerationContext } from "./context";
import { prepareBriefingFeatures } from "./features";
import { buildBriefingPrompt } from "./prompt";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

/**
 * The user's full provider chain, so a hard failure on the primary (401,
 * 5xx, network) cascades to the next configured fallback rather than
 * surfacing to the dashboard. Null when there is no provider at all.
 *
 * The consent gate runs on the resolved chain before anything leaves for a
 * model. Required for the operator's global key (`admin-openai`); BYOK /
 * local / ChatGPT-OAuth chains stay ungated. It throws ConsentRequiredError,
 * which `apiHandler` answers with 403 + `consent.ai.required`.
 */
export async function resolveConsentedBriefingChain(
  userId: string,
): Promise<ProviderChainResolved[] | null> {
  const chain = await resolveProviderChain(userId, "briefing");
  if (chain.length === 0) return null;
  await assertConsentForChain({ userId, chain, surface: "insights" });
  return chain;
}

export type GenerateOutcome =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; refusal: BriefingRefusal };

export async function generateBriefing(args: {
  ctx: GenerationContext;
  chain: ProviderChainResolved[];
  ipAddress: string | null;
}): Promise<GenerateOutcome> {
  const { ctx, chain } = args;
  const prepared = await prepareBriefingFeatures(ctx);
  if (prepared === null) return { ok: false, refusal: "payload-too-large" };

  const prompt = await buildBriefingPrompt(ctx, prepared);
  const call: BriefingCall = { ctx, chain, prompt };

  const first = await runFirstCompletion(call);
  if (!first.ok) return first;

  // The same gate the background generation runs (`briefing-gate.ts`): the
  // reply's shape, then its numbers, each with a corrective retry. A
  // reply whose briefing the card could not render is a failed generation,
  // recorded as one, and nothing is written, so the last good briefing
  // stays. A retry repairs a reply and reasons no further.
  const retry: BriefingRetry = (correction, stage) =>
    runBriefingCall(call, {
      userPrompt: `${prompt.userPrompt}\n\n${correction}`,
      stage,
      reasoning: false,
    });
  const inputs = {
    features: prepared.features,
    groundingExtra: prompt.comparisonSnapshot,
    locale: ctx.locale,
  };
  const repaired = await parseOrRepairBriefingReply({
    first: {
      result: first.result,
      workingProviderType: first.workingProviderType,
    },
    inputs,
    retry,
  });
  if (!repaired.ok) return { ok: false, refusal: replyRefusal(ctx, repaired) };

  // At most one corrective call: the browser waits for the generation and
  // one more (FORCE_ADVISOR_MODEL_CALLS), so a reply the shape retry
  // repaired gets no number retry; an ungrounded briefing in it is replaced
  // by the previous one, as after a failed number retry.
  const grounded = await groundBriefingReply({
    reply: repaired,
    inputs,
    cachedText: ctx.cachedText,
    retry: repaired.retried ? null : retry,
  });
  const reply = {
    insights: grounded.insights,
    result: grounded.result,
    workingProviderType: grounded.workingProviderType,
    briefingOmittedReason: grounded.briefingStrippedHard
      ? ("ungrounded" as const)
      : null,
  };

  // A withdrawal while the calls ran already purged the stored briefing; this
  // write would bring it back.
  await assertConsentForChain({
    userId: ctx.userId,
    chain,
    surface: "insights",
  });
  return commitBriefing(call, prepared, reply, {
    ipAddress: args.ipAddress,
    fallbackHopCount: first.fallbackHopCount,
  });
}

/** The refusal for a reply the gate could not repair. */
function replyRefusal(
  ctx: GenerationContext,
  miss: Extract<RepairedReply, { ok: false }>,
): BriefingRefusal {
  // Consent was withdrawn while the first call ran. The same 403 the chain
  // resolution answers with.
  if (miss.retryError instanceof ConsentRequiredError) throw miss.retryError;
  // The day's ceiling refused the correction pass: no provider was asked, so
  // it is no failed generation either.
  if (miss.retryError instanceof BriefingBudgetExceededError) {
    return "budget-exceeded";
  }
  fireAndForget(
    () =>
      recordBriefingFailure({
        userId: ctx.userId,
        reason: miss.miss.reason,
        locale: ctx.locale,
      }),
    { action: "insights.briefing_failure.record" },
  );
  // A 502 here triggers Cloudflare's HTML error rewrite, which breaks
  // `await res.json()` on the client; the refusal stays a JSON 422 so the
  // React Query mutation can read the body and surface a readable message.
  if (miss.miss.reason === "invalid-briefing") {
    annotate({
      action: { name: "insights.generate.briefing_invalid" },
      meta: { issueCount: miss.miss.issues.length },
    });
    return "response-invalid-briefing";
  }
  // Truncation-aware (#470): `finishReason === "length"` means the model
  // hit the output-token ceiling and the JSON was cut off mid-string, which
  // is a budget problem, not a model-quality one.
  if (miss.result.finishReason === "length") {
    annotate({ meta: { insights_response_truncated: true } });
    return "response-truncated";
  }
  return "response-invalid-json";
}
