/**
 * The shared briefing gate (`briefing-gate.ts`): a reply's shape gets one
 * corrective retry, its numbers get one, and what still fails is refused or
 * replaced by the previous briefing. Both generation paths run it, so the
 * on-demand "Re-run analysis" repairs what the nightly run repairs.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logging/context", () => ({ annotate: vi.fn() }));

import {
  groundBriefingReply,
  parseOrRepairBriefingReply,
  type BriefingGateInputs,
  type BriefingRetry,
} from "@/lib/insights/briefing-gate";
import type { AggregatedFeatures } from "@/lib/insights/features";
import type { RunRawWithFallbackResult } from "@/lib/ai/provider-runner";

const SIGNAL = {
  metric: "weight",
  label: "Weight",
  latest: 82.4,
  latestDaysAgo: 0,
  avg7: 82.9,
  avg30: 83.6,
  deltaVs7: -0.5,
  deltaVs30: -1.2,
  spread30: 0.6,
  outsideNormalSwing: true,
  emergingTrend: "falling",
  recentAnomaly: null,
};

const inputs: BriefingGateInputs = {
  features: { signalsOfDay: [SIGNAL] } as unknown as AggregatedFeatures,
  groundingExtra: undefined,
  locale: "en",
};

function payload(paragraph: string) {
  return JSON.stringify({
    summary: "ok",
    recommendations: [],
    dailyBriefing: {
      paragraph,
      keyFindings: [],
      signalsOfDay: [
        {
          headline: "Weight",
          nudge: "Keep going.",
          delta: null,
          sourceMetric: "weight",
        },
      ],
    },
  });
}

type Reply = RunRawWithFallbackResult["result"];

function answered(content: string, providerType = "openai") {
  const result: Reply = {
    content,
    tokensUsed: 1,
    model: "m",
    providerType: providerType as Reply["providerType"],
  };
  return { result, workingProviderType: providerType };
}

function retryAnswering(...contents: string[]): BriefingRetry {
  const queue = [...contents];
  return vi.fn(async () => {
    const content = queue.shift();
    if (content === undefined) throw new Error("unscripted retry");
    return {
      result: answered(content, "anthropic").result,
      workingProvider: { providerType: "anthropic" },
    } as unknown as RunRawWithFallbackResult;
  });
}

describe("parseOrRepairBriefingReply", () => {
  it("repairs a reply that is not JSON with one corrective retry", async () => {
    const retry = retryAnswering(payload("Your weight is 82.4 kg."));
    const out = await parseOrRepairBriefingReply({
      first: answered("Sure! Here is your briefing."),
      inputs,
      retry,
    });
    expect(out.ok).toBe(true);
    expect(retry).toHaveBeenCalledWith(expect.any(String), "json-retry");
    if (out.ok) expect(out.workingProviderType).toBe("anthropic");
  });

  it("refuses after the one retry, naming what the reply missed", async () => {
    const retry = retryAnswering("still not JSON");
    const out = await parseOrRepairBriefingReply({
      first: answered("Sure!"),
      inputs,
      retry,
    });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.miss.reason).toBe("invalid-json");
      expect(out.retryError).toBeNull();
    }
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("gives a reply the token ceiling cut off no correction pass", async () => {
    const retry = retryAnswering(payload("Your weight is 82.4 kg."));
    const first = answered('{"summary": "cut off mid');
    first.result.finishReason = "length";
    const out = await parseOrRepairBriefingReply({ first, inputs, retry });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.result.finishReason).toBe("length");
    expect(retry).not.toHaveBeenCalled();
  });

  it("asks nothing more of a reply that passes", async () => {
    const retry = retryAnswering();
    const out = await parseOrRepairBriefingReply({
      first: answered(payload("Your weight is 82.4 kg.")),
      inputs,
      retry,
    });
    expect(out.ok).toBe(true);
    expect(retry).not.toHaveBeenCalled();
  });
});

describe("groundBriefingReply", () => {
  async function reply(paragraph: string) {
    const parsed = await parseOrRepairBriefingReply({
      first: answered(payload(paragraph)),
      inputs,
      retry: retryAnswering(),
    });
    if (!parsed.ok) throw new Error("fixture does not parse");
    return parsed;
  }

  it("keeps the corrected reply when the retry grounds it", async () => {
    const retry = retryAnswering(payload("Your weight is 82.4 kg."));
    const out = await groundBriefingReply({
      reply: await reply("Your weight dropped 6.4 kg."),
      inputs,
      cachedText: null,
      retry,
    });
    expect(retry).toHaveBeenCalledWith(expect.any(String), "grounding-retry");
    expect(out.briefingStrippedHard).toBe(false);
    expect(
      (out.insights as { dailyBriefing: { paragraph: string } }).dailyBriefing
        .paragraph,
    ).toBe("Your weight is 82.4 kg.");
  });

  it("discards a briefing the retry cannot ground", async () => {
    const out = await groundBriefingReply({
      reply: await reply("Your weight dropped 6.4 kg."),
      inputs,
      cachedText: null,
      retry: retryAnswering(payload("Your weight dropped 9.3 kg.")),
    });
    expect(out.briefingStrippedHard).toBe(true);
    expect(
      (out.insights as { dailyBriefing: unknown }).dailyBriefing,
    ).toBeNull();
  });

  it("reads the numbers in the reader's language", async () => {
    const steps: BriefingGateInputs = {
      ...inputs,
      features: {
        signalsOfDay: [SIGNAL],
        activity: { avg7: 8512 },
      } as unknown as AggregatedFeatures,
      locale: "de",
    };
    const retry = retryAnswering();
    const out = await groundBriefingReply({
      reply: await reply("Im Schnitt waren es 8.512 Schritte am Tag."),
      inputs: steps,
      cachedText: null,
      retry,
    });
    expect(retry).not.toHaveBeenCalled();
    expect(out.briefingStrippedHard).toBe(false);
  });

  it("spends no call when the caller has none left", async () => {
    const out = await groundBriefingReply({
      reply: await reply("Your weight dropped 6.4 kg."),
      inputs,
      cachedText: null,
      retry: null,
    });
    expect(out.briefingStrippedHard).toBe(true);
  });
});
