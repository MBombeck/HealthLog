/**
 * #2159 — the operator's key from the setup, serving a person who has no key
 * of their own, against real Postgres.
 *
 * The setup's server step writes the operator's key through
 * `PUT /api/admin/ai-settings` with the Gemini preset: Google's
 * OpenAI-compatible base URL and `gemini-2.5-flash`. Document reading worked
 * on it; the Coach and the insights answered nothing. This drives exactly
 * that write path, then the one resolver every AI feature reads
 * (`resolveProviderChain`), the Coach's turn level, and a Coach round at the
 * Coach's budget against a simulated Google endpoint whose thinking model
 * counts its thought against `max_tokens`
 * (https://ai.google.dev/gemini-api/docs/openai#thinking).
 *
 * The Coach settings must offer reasoning on that key as they do on a
 * personal gateway, and the round must come back with text.
 *
 * Mutation check: put `return this.type === "openai-compatible"` back into
 * `OpenAIClient.isGateway` and the round goes red with "OpenAI returned
 * empty content"; drop the `admin-key` gateway branch in `reasoningSupport`
 * and the settings case does.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const wire = vi.hoisted(() => ({
  bodies: [] as Record<string, unknown>[],
}));
vi.mock("@/lib/safe-fetch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/safe-fetch")>();
  return {
    ...actual,
    safeFetch: async (url: string | URL, init?: RequestInit) => {
      const target = String(url);
      if (!target.startsWith(GEMINI)) {
        throw new Error(`unexpected egress to ${target}`);
      }
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      wire.bodies.push(body);
      return geminiReply(body);
    },
  };
});

import { getPrismaClient, truncateAllTables } from "./setup";
import { callRoute } from "../kit/call-route";
import { makeAdmin, makeSession, makeUser } from "../kit/factories";

const GEMINI = "https://generativelanguage.googleapis.com/v1beta/openai";
const MODEL = "gemini-2.5-flash";
/** What the model wants to think about a Coach question. */
const THOUGHT = 1500;
const EFFORT_CAP: Record<string, number> = {
  none: 0,
  minimal: 1024,
  low: 1024,
  medium: 8192,
  high: 24_576,
};

/** Google's endpoint: the thought counts against `max_tokens`. */
function geminiReply(body: Record<string, unknown>): Response {
  const budget = Number(body.max_tokens ?? body.max_completion_tokens);
  const effort = body.reasoning_effort as string | undefined;
  const thought = Math.min(
    THOUGHT,
    effort === undefined ? Infinity : EFFORT_CAP[effort],
  );
  const answered = budget - thought >= 200;
  return Response.json({
    id: "gemini-1",
    object: "chat.completion",
    model: MODEL,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: answered ? "Your readings held steady this week." : null,
        },
        finish_reason: answered ? "stop" : "length",
      },
    ],
    usage: {
      prompt_tokens: 900,
      completion_tokens: answered ? thought + 40 : budget,
      total_tokens: 900 + (answered ? thought + 40 : budget),
    },
  });
}

const prisma = getPrismaClient();

/** The setup's server step, exactly as `ai-step.tsx` sends it. */
async function setUpOperatorKey(): Promise<void> {
  const { PUT } = await import("@/app/api/admin/ai-settings/route");
  const admin = await makeAdmin();
  const res = await callRoute(PUT, {
    method: "PUT",
    route: "/api/admin/ai-settings",
    auth: await makeSession(admin),
    body: { baseUrl: GEMINI, model: MODEL, apiKey: "operator-gemini-key" },
    contract: { skip: "admin route, not in the public contract" },
  });
  expect(res.status).toBe(200);
}

beforeEach(async () => {
  await truncateAllTables(prisma);
  wire.bodies.length = 0;
  const { resetReasoningDialectCache } =
    await import("@/lib/ai/reasoning/dialect-cache");
  resetReasoningDialectCache();
});

describe("the setup's Gemini key serves a person without a key (#2159)", () => {
  it("answers a Coach round through the one resolver", async () => {
    await setUpOperatorKey();
    const person = await makeUser();

    const { resolveProviderChain } = await import("@/lib/ai/provider");
    const chain = await resolveProviderChain(person.id, null);
    expect(chain.map((entry) => entry.providerType)).toEqual(["admin-openai"]);

    const { resolveCoachTurnReasoningLevel } =
      await import("@/lib/ai/reasoning/controls");
    const level = await resolveCoachTurnReasoningLevel(null);
    const { AI_BUDGETS } = await import("@/lib/ai/ai-budgets");

    const result = await chain[0].instance.generateCompletion({
      system: "You are the Coach.",
      messages: [{ role: "user", content: "How was my blood pressure?" }],
      temperature: AI_BUDGETS.coach.temperature,
      maxTokens: AI_BUDGETS.coach.maxTokens,
      ...(level === "off"
        ? {}
        : { reasoning: { effort: level, summaries: false } }),
    });

    expect(result.content.trim()).not.toBe("");
    expect(wire.bodies).toHaveLength(1);
    expect(wire.bodies[0].model).toBe(MODEL);
  });

  it("offers Coach reasoning on that key, as on a personal gateway", async () => {
    await setUpOperatorKey();
    const person = await makeUser();
    const { loadCoachReasoningState } =
      await import("@/lib/ai/reasoning/controls");
    const { parseCoachPrefs } = await import("@/lib/validations/coach-prefs");
    const { providerWorkAuthorityForRecord } =
      await import("@/lib/sharing/provider-work-authority");
    const state = await loadCoachReasoningState({
      prefs: parseCoachPrefs(null),
      recordId: person.id,
      authority: providerWorkAuthorityForRecord(person.id),
    });
    expect(state.available).toBe(true);
  });
});
