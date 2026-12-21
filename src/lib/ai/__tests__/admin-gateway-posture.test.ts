/**
 * #2159 — the operator's key on Google's OpenAI-compatible endpoint, at the
 * wire.
 *
 * The setup's Gemini preset stores the operator's key with Google's base URL
 * and `gemini-2.5-flash`. The client used to give that slot the
 * `api.openai.com` posture because of its tag: no reasoning field and no
 * thinking room. Gemini 2.5 thinks by default and counts the thought against
 * `max_tokens`, so the Coach's 600-token round came back with no content and
 * `finish_reason: "length"`, every time. Document reading asks for 8000 and
 * worked. The same key and URL saved as a personal gateway answered.
 *
 * The simulated endpoint follows Google's documented mapping
 * (https://ai.google.dev/gemini-api/docs/openai#thinking): `reasoning_effort`
 * caps the thinking (`none` switches it off), absent it the model thinks as
 * long as it likes, and the thought counts against `max_tokens`. The model
 * here wants 1500 tokens of thought for a Coach question.
 *
 * Mutation check: put `return this.type === "openai-compatible"` back into
 * `OpenAIClient.isGateway` and the operator cases go red; drop the `admin-key`
 * arm's gateway branch in `reasoningSupport` and the settings case does.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const safeFetch = vi.fn();
vi.mock("@/lib/safe-fetch", () => ({
  safeFetch: (...a: unknown[]) => safeFetch(...a),
}));
vi.mock("@/lib/ai/local-host-allowlist", () => ({
  aiEgressPolicyFor: () => ({}),
  isLocalAiHostAllowed: () => true,
}));
vi.mock("@/lib/db", () => ({ prisma: {} }));

import { AI_BUDGETS } from "@/lib/ai/ai-budgets";
import {
  isOpenAIGatewayEntry,
  resetMaxTokensRefusals,
  resetSeedRefusals,
} from "@/lib/ai/openai-capabilities";
import { OpenAIClient } from "@/lib/ai/openai-client";
import { resetJsonModeDialectCache } from "@/lib/ai/json-dialect";
import { resetReasoningDialectCache } from "@/lib/ai/reasoning/dialect-cache";
import { reasoningSupportForChainEntry } from "@/lib/ai/reasoning/resolve";
import { reasoningSupport } from "@/lib/ai/reasoning/support";
import type { CompletionParams } from "@/lib/ai/types";

const GEMINI = "https://generativelanguage.googleapis.com/v1beta/openai";
const MODEL = "gemini-2.5-flash";
const THOUGHT = 1500;
const EFFORT_CAP: Record<string, number> = {
  none: 0,
  minimal: 1024,
  low: 1024,
  medium: 8192,
  high: 24_576,
};

/** Google's endpoint with a thinking model behind it. */
function gemini(answer: string) {
  return async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as Record<string, unknown>;
    const budget = Number(body.max_tokens ?? body.max_completion_tokens);
    const effort = body.reasoning_effort as string | undefined;
    const cap = effort === undefined ? Infinity : EFFORT_CAP[effort];
    const thought = Math.min(THOUGHT, cap);
    const room = budget - thought;
    const answered = room >= 200;
    return new Response(
      JSON.stringify({
        id: "gemini-1",
        object: "chat.completion",
        model: MODEL,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: answered ? answer : null },
            finish_reason: answered ? "stop" : "length",
          },
        ],
        usage: {
          prompt_tokens: 900,
          completion_tokens: answered ? thought + 120 : budget,
          total_tokens: 900 + (answered ? thought + 120 : budget),
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
}

/** The operator's key exactly as `resolveProviderChain` builds it. */
const operatorKey = (baseUrl = GEMINI, model = MODEL) =>
  new OpenAIClient({
    apiKey: "operator-key",
    model,
    baseUrl,
    operatorTrusted: true,
  });

/** A Coach round as the tool loop sends it. */
const coachRound = (): CompletionParams => ({
  system: "You are the Coach.",
  messages: [{ role: "user", content: "How was my blood pressure?" }],
  temperature: AI_BUDGETS.coach.temperature,
  maxTokens: AI_BUDGETS.coach.maxTokens,
  reasoning: { effort: "medium", summaries: false },
});

const lastBody = () =>
  JSON.parse(
    (safeFetch.mock.calls.at(-1)![1] as { body: string }).body,
  ) as Record<string, unknown>;

beforeEach(() => {
  safeFetch.mockReset();
  resetReasoningDialectCache();
  resetJsonModeDialectCache();
  resetMaxTokensRefusals();
  resetSeedRefusals();
});

describe("the operator's key on Google's endpoint (#2159)", () => {
  it("answers a Coach round with the thinking room on top", async () => {
    safeFetch.mockImplementation(gemini("Your readings were steady."));
    const result = await operatorKey().generateCompletion(coachRound());
    expect(result.content).toBe("Your readings were steady.");
    expect(result.providerType).toBe("admin-key");
    const body = lastBody();
    expect(body.reasoning_effort).toBe("medium");
    expect(Number(body.max_tokens)).toBeGreaterThan(AI_BUDGETS.coach.maxTokens);
  });

  it("speaks exactly as a personal gateway on the same endpoint", async () => {
    safeFetch.mockImplementation(gemini("Same."));
    await operatorKey().generateCompletion(coachRound());
    const operator = lastBody();
    resetReasoningDialectCache();
    await new OpenAIClient({
      apiKey: "operator-key",
      model: MODEL,
      baseUrl: GEMINI,
      providerType: "openai-compatible",
    }).generateCompletion(coachRound());
    expect(operator).toEqual(lastBody());
  });

  it("reports an answerless reply as an empty answer, never as text", async () => {
    safeFetch.mockImplementation(gemini("   \n"));
    const err = await operatorKey()
      .generateCompletion(coachRound())
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).toMatchObject({ httpStatus: 0, kind: "empty_response" });
  });
});

describe("the operator's key on OpenAI keeps OpenAI's posture", () => {
  it("sends no reasoning field for a model that does not reason", async () => {
    safeFetch.mockImplementation(async () =>
      Response.json({
        choices: [
          {
            message: { role: "assistant", content: "Fine." },
            finish_reason: "stop",
          },
        ],
      }),
    );
    await operatorKey("https://api.openai.com/v1", "gpt-4o").generateCompletion(
      coachRound(),
    );
    const body = lastBody();
    expect(body).not.toHaveProperty("reasoning_effort");
    expect(body.max_tokens).toBe(AI_BUDGETS.coach.maxTokens);
  });

  it("tells the gateway from OpenAI by the base URL, not by the tag", () => {
    expect(isOpenAIGatewayEntry("admin-key", GEMINI)).toBe(true);
    expect(isOpenAIGatewayEntry("admin-key", "https://api.openai.com/v1")).toBe(
      false,
    );
    expect(
      isOpenAIGatewayEntry(
        "admin-key",
        "https://example.openai.azure.com/openai/v1",
      ),
    ).toBe(false);
    // The person's own OpenAI key is pinned to api.openai.com: no base URL.
    expect(isOpenAIGatewayEntry("admin-key", undefined)).toBe(false);
    expect(isOpenAIGatewayEntry("codex", GEMINI)).toBe(false);
    expect(isOpenAIGatewayEntry("openai-compatible", GEMINI)).toBe(true);
  });
});

describe("what the settings say the operator's key can do", () => {
  it("offers reasoning on Google's endpoint, as for a personal gateway", () => {
    expect(
      reasoningSupportForChainEntry("admin-openai", {
        adminModel: MODEL,
        adminBaseUrl: GEMINI,
      }),
    ).toEqual(
      reasoningSupport("openai-compatible", MODEL, { baseUrl: GEMINI }),
    );
    expect(
      reasoningSupportForChainEntry("admin-openai", { adminModel: "gpt-4o" })
        .effort,
    ).toBe(false);
  });
});
