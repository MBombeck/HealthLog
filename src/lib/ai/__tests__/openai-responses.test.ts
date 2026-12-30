import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenAIClient } from "../openai-client";
import { resetChatCompletionsRefusals } from "../openai-capabilities";
import { resetReasoningDialectCache } from "../reasoning/dialect-cache";
import type { AiToolDef, CompletionParams } from "../types";

vi.mock("undici", async (importOriginal) => {
  const actual = await importOriginal<typeof import("undici")>();
  return {
    ...actual,
    fetch: (input: unknown, init?: unknown) =>
      (globalThis.fetch as unknown as (i: unknown, n?: unknown) => unknown)(
        input,
        init,
      ),
  };
});

/**
 * #2321 — OpenAI's newer reasoning models take tool calls on the Responses
 * API only, so the Coach failed there with a 400 while the connection test
 * passed. Shapes from
 * https://developers.openai.com/api/docs/guides/migrate-to-responses
 */
const TOOLS: AiToolDef[] = [
  {
    name: "get_weather",
    description: "Weather for a city",
    parameters: { type: "object", properties: { city: { type: "string" } } },
  },
];
const OPENAI = "https://api.openai.com/v1";
const AZURE = "https://example.openai.azure.com/openai/v1";

const client = (model: string, baseUrl = OPENAI, gateway = false) =>
  new OpenAIClient({
    apiKey: "sk-test",
    model,
    baseUrl,
    ...(gateway ? { providerType: "openai-compatible" as const } : {}),
  });

const params = (extra: Partial<CompletionParams> = {}): CompletionParams => ({
  system: "You are terse.",
  messages: [{ role: "user", content: "Weather in Paris?" }],
  maxTokens: 600,
  tools: TOOLS,
  ...extra,
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

const REASONING = {
  type: "reasoning",
  id: "rs_1",
  summary: [],
  encrypted_content: "opaque",
};
const text = (value: string) => ({
  type: "message",
  role: "assistant",
  content: [{ type: "output_text", text: value }],
});
const CALL = {
  type: "function_call",
  id: "fc_1",
  call_id: "call_1",
  name: "get_weather",
  arguments: '{"city":"Paris"}',
  status: "completed",
};
const USAGE = {
  total_tokens: 90,
  input_tokens_details: { cached_tokens: 12 },
  output_tokens_details: { reasoning_tokens: 40 },
};

function stub(...replies: Response[]) {
  const mock = vi.fn();
  for (const reply of replies) mock.mockResolvedValueOnce(reply);
  vi.stubGlobal("fetch", mock);
  return {
    mock,
    url: (n = 0) => String(mock.mock.calls[n][0]),
    body: (n = 0) => JSON.parse(mock.mock.calls[n][1].body),
  };
}

beforeEach(() => {
  resetChatCompletionsRefusals();
  resetReasoningDialectCache();
});

describe("tool rounds of OpenAI's reasoning models", () => {
  it("go to the Responses API, keep nothing there, and hand the reasoning on", async () => {
    const wire = stub(
      json({ status: "completed", output: [REASONING, CALL], usage: USAGE }),
      json({ status: "completed", output: [text("Sunny.")], usage: USAGE }),
    );
    const openai = client("gpt-5.5");
    const first = await openai.generateCompletion(
      params({ reasoning: { effort: "medium", summaries: true } }),
    );

    expect(wire.url()).toBe(`${OPENAI}/responses`);
    expect(wire.body()).toMatchObject({
      model: "gpt-5.5",
      instructions: "You are terse.",
      store: false,
      include: ["reasoning.encrypted_content"],
      reasoning: { effort: "medium" },
      tool_choice: "auto",
      max_output_tokens: 600 + 4096,
    });
    expect(wire.body().tools[0]).toMatchObject({
      type: "function",
      name: "get_weather",
    });
    expect(first).toMatchObject({
      finishReason: "tool_calls",
      tokensUsed: 90,
      cachedInputTokens: 12,
      reasoning: { tokens: 40 },
      toolCalls: [
        { id: "call_1", name: "get_weather", arguments: '{"city":"Paris"}' },
      ],
    });

    const second = await openai.generateCompletion(
      params({
        toolChoice: "none",
        messages: [
          { role: "user", content: "Weather in Paris?" },
          {
            role: "assistant",
            content: "",
            toolCalls: first.toolCalls,
            providerState: first.providerState,
          },
          { role: "tool", toolCallId: "call_1", content: "sunny" },
        ],
      }),
    );
    const input = wire.body(1).input as Array<{ type?: string }>;
    const kinds = input.map((item) => item.type);
    expect(kinds.indexOf("reasoning")).toBeGreaterThan(-1);
    expect(kinds.indexOf("reasoning")).toBeLessThan(
      kinds.indexOf("function_call"),
    );
    expect(kinds).toContain("function_call_output");
    expect(wire.body(1).tool_choice).toBe("none");
    expect(second.content).toBe("Sunny.");
  });

  it("say their lowest level when the caller names none, with room to think", async () => {
    const wire = stub(json({ status: "completed", output: [text("ok")] }));
    await client("gpt-5.5").generateCompletion(params());
    expect(wire.body().reasoning).toEqual({ effort: "none" });
    expect(wire.body().max_output_tokens).toBe(600 + 1024);
  });

  it.each([
    ["a round without tools", client("gpt-5.5"), { tools: undefined }],
    ["an older model", client("gpt-4o"), {}],
    ["a gateway", client("gpt-5.5", "https://gw.example.com/v1", true), {}],
  ])("stay on Chat Completions for %s", async (_name, openai, extra) => {
    const wire = stub(
      json({
        choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
      }),
    );
    await openai.generateCompletion(params(extra));
    expect(wire.url()).toMatch(/\/chat\/completions$/);
  });

  it("follow the refusal of a deployment whose name hides the model, and remember", async () => {
    const wire = stub(
      json(
        {
          error: {
            message:
              "Function tools with reasoning_effort are not supported for this model in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.",
          },
        },
        400,
      ),
      json({ status: "completed", output: [text("ok")] }),
      json({ status: "completed", output: [text("again")] }),
    );
    const azure = client("coach-prod", AZURE);
    expect((await azure.generateCompletion(params())).content).toBe("ok");
    expect((await azure.generateCompletion(params())).content).toBe("again");
    expect([0, 1, 2].map((n) => wire.url(n).split("/v1/")[1])).toEqual([
      "chat/completions",
      "responses",
      "responses",
    ]);
  });

  it("report a generation that failed inside a 200", async () => {
    stub(
      json({
        status: "failed",
        error: { code: "server_error", message: "key sk-abcdefgh12345 broke" },
        output: [],
      }),
    );
    const error = await client("gpt-5.5")
      .generateCompletion(params())
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      kind: "stream_failed",
      errorCode: "server_error",
    });
    expect((error as { bodyExcerpt: string }).bodyExcerpt).not.toContain(
      "abcdefgh12345",
    );
  });

  it("does not run a call the budget cut off", async () => {
    stub(
      json({
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output: [text("Let me look"), { ...CALL, status: "incomplete" }],
      }),
    );
    const result = await client("gpt-5.5").generateCompletion(params());
    expect(result.toolCalls).toBeUndefined();
    expect(result.finishReason).toBe("length");
  });
});
