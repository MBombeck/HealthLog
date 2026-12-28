/**
 * #2325 — OpenAI-compatible gateways and local endpoints in front of models
 * that refuse sampling parameters (such as Claude 4.7+ behind a proxy).
 *
 * When the endpoint answers HTTP 400 or 422 naming `temperature`, `top_p` or
 * `sampling` as refused, both `LocalOpenAICompatibleClient` (buffered and
 * streaming) and `OpenAIClient` drop `temperature`, retry once within the
 * existing request budget, and remember the refusal per endpoint and model.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("@/lib/logging/context", () => ({ annotate: vi.fn() }));
vi.mock("../local-host-allowlist", () => ({ aiEgressPolicyFor: () => ({}) }));

import {
  isResponseFormatRejection,
  resetJsonModeDialectCache,
} from "../json-dialect";
import { LocalOpenAICompatibleClient } from "../local-client";
import {
  resetMaxTokensRefusals,
  resetSeedRefusals,
  resetTemperatureRefusals,
} from "../openai-capabilities";
import { OpenAIClient } from "../openai-client";
import { resetReasoningDialectCache } from "../reasoning/dialect-cache";
import { MAX_REQUESTS_PER_CALL } from "../request-hops";
import { singleUserTurn } from "../types";
import { isSamplingRejection } from "../wire-refusal";

const GATEWAY = "https://proxy.example.com/v1";
const LOCAL = "http://localhost:4000/v1";

const ANTHROPIC_TEMP_DEPRECATED = JSON.stringify({
  type: "error",
  error: {
    type: "invalid_request_error",
    message: "`temperature` is deprecated for this model.",
  },
});

const ANTHROPIC_SAMPLING_REFUSED = JSON.stringify({
  type: "error",
  error: {
    type: "invalid_request_error",
    message: "temperature: this model does not accept sampling parameters",
  },
});

const PYDANTIC_422_TEMP = JSON.stringify({
  detail: [
    { loc: ["body", "temperature"], msg: "Extra inputs are not permitted" },
  ],
});

const RESPONSE_FORMAT_REFUSED = JSON.stringify({
  error: { message: "Unsupported parameter: response_format" },
});

const USER_TEMP_400 = JSON.stringify({
  error: {
    message:
      "Invalid request: prompt mentioning 'my body temperature is 38.5 C' exceeds context length",
  },
});

function okJson(content = '{"ok":true}') {
  return {
    ok: true,
    status: 200,
    headers: { get: () => "application/json" },
    json: () =>
      Promise.resolve({
        choices: [{ message: { content }, finish_reason: "stop" }],
        usage: { total_tokens: 9 },
      }),
  };
}

function okSse(chunks: string[]) {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const delta of chunks) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ choices: [{ delta: { content: delta } }] })}\n\n`,
          ),
        );
      }
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { total_tokens: 11 } })}\n\n`,
        ),
      );
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return {
    ok: true,
    status: 200,
    headers: {
      get: (k: string) =>
        k.toLowerCase() === "content-type" ? "text/event-stream" : null,
    },
    body,
  };
}

function errReply(status: number, body: string) {
  return {
    ok: false,
    status,
    headers: { get: () => "application/json" },
    text: () => Promise.resolve(body),
  };
}

function bodyOf(mock: ReturnType<typeof vi.fn>, call = 0) {
  return JSON.parse(mock.mock.calls[call][1].body) as Record<string, unknown>;
}

const turn = (extra?: { responseFormat?: "json"; seed?: number }) =>
  singleUserTurn({ system: "s", user: "u", ...extra });

beforeEach(() => {
  vi.restoreAllMocks();
  resetTemperatureRefusals();
  resetSeedRefusals();
  resetMaxTokensRefusals();
  resetJsonModeDialectCache();
  resetReasoningDialectCache();
});

describe("isSamplingRejection", () => {
  it.each([
    [400, ANTHROPIC_TEMP_DEPRECATED],
    [400, ANTHROPIC_SAMPLING_REFUSED],
    [422, PYDANTIC_422_TEMP],
    [
      400,
      '{"error":"litellm.UnsupportedParamsError: does not support parameters: [\'temperature\']"}',
    ],
    [400, '{"error":"top_p is not supported for this model"}'],
    [400, '{"error":"sampling parameters cannot be set on this model"}'],
    [400, '{"error":"temperature is no longer supported"}'],
  ])("recognises HTTP %i refusal: %s", (status, body) => {
    expect(isSamplingRejection(status, body, "claude-opus-4-7")).toBe(true);
  });

  it("ignores a 400 whose text merely contains temperature from user content", () => {
    expect(isSamplingRejection(400, USER_TEMP_400, "claude-opus-4-7")).toBe(
      false,
    );
    expect(
      isSamplingRejection(
        400,
        '{"error":{"message":"Content policy violation for question about fever temperature"}}',
        "claude-opus-4-7",
      ),
    ).toBe(false);
  });

  it("ignores a match that comes only from the model name", () => {
    expect(
      isSamplingRejection(
        400,
        '{"error":{"message":"model \'custom-temperature-v1\' is not supported"}}',
        "custom-temperature-v1",
      ),
    ).toBe(false);
  });

  it.each([401, 403, 404, 429, 500, 503])(
    "never learns from HTTP %i",
    (status) => {
      expect(
        isSamplingRejection(
          status,
          ANTHROPIC_SAMPLING_REFUSED,
          "claude-opus-4-7",
        ),
      ).toBe(false);
    },
  );

  it("never lets a temperature or sampling refusal flip JSON mode off", () => {
    expect(isResponseFormatRejection(400, ANTHROPIC_SAMPLING_REFUSED)).toBe(
      false,
    );
    expect(
      isResponseFormatRejection(
        400,
        '{"error":"Unknown parameter: temperature"}',
      ),
    ).toBe(false);
    expect(
      isResponseFormatRejection(
        422,
        '{"error":"Unsupported parameter: top_p"}',
      ),
    ).toBe(false);
    // Still flips when response_format is named alongside temperature.
    expect(
      isResponseFormatRejection(
        400,
        '{"error":"Unsupported parameters: temperature, response_format"}',
      ),
    ).toBe(true);
  });
});

describe("LocalOpenAICompatibleClient — temperature refusal", () => {
  const local = (model: string, baseUrl = LOCAL) =>
    new LocalOpenAICompatibleClient({ apiKey: "k", model, baseUrl });

  it.each([
    ["HTTP 400", 400, ANTHROPIC_TEMP_DEPRECATED],
    ["HTTP 422", 422, PYDANTIC_422_TEMP],
  ])(
    "retries once without temperature on %s and omits it on the next call",
    async (_label, status, body) => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(errReply(status, body))
        .mockResolvedValue(okJson("ok"));
      vi.stubGlobal("fetch", fetchMock);

      const client = local("anthropic/claude-opus-4-7");
      const first = await client.generateCompletion(turn());
      const second = await client.generateCompletion(turn());

      expect(first.content).toBe("ok");
      expect(second.content).toBe("ok");
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(bodyOf(fetchMock, 0)).toHaveProperty("temperature", 0.3);
      expect(bodyOf(fetchMock, 1)).not.toHaveProperty("temperature");
      expect(bodyOf(fetchMock, 2)).not.toHaveProperty("temperature");
    },
  );

  it("keeps sending temperature for another model on the same endpoint", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(errReply(400, ANTHROPIC_SAMPLING_REFUSED))
      .mockResolvedValue(okJson("ok"));
    vi.stubGlobal("fetch", fetchMock);

    await local("anthropic/claude-opus-4-7").generateCompletion(turn());
    await local("anthropic/claude-sonnet-4-6").generateCompletion(turn());

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(bodyOf(fetchMock, 1)).not.toHaveProperty("temperature");
    expect(bodyOf(fetchMock, 2)).toHaveProperty("temperature", 0.3);
  });

  it("reports an unrelated 400 unchanged even when user text mentions temperature", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(errReply(400, USER_TEMP_400))
      .mockResolvedValueOnce(okJson("ok"));
    vi.stubGlobal("fetch", fetchMock);

    const client = local("anthropic/claude-opus-4-7");
    await expect(client.generateCompletion(turn())).rejects.toMatchObject({
      httpStatus: 400,
      upstream: "local",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await client.generateCompletion(turn());
    expect(bodyOf(fetchMock, 1)).toHaveProperty("temperature", 0.3);
  });

  it("learns temperature then response_format within the bounded retry", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(errReply(400, ANTHROPIC_TEMP_DEPRECATED))
      .mockResolvedValueOnce(errReply(400, RESPONSE_FORMAT_REFUSED))
      .mockResolvedValueOnce(okJson('{"ok":true}'));
    vi.stubGlobal("fetch", fetchMock);

    const client = local("anthropic/claude-opus-4-7");
    await expect(
      client.generateCompletion(turn({ responseFormat: "json" })),
    ).rejects.toMatchObject({ httpStatus: 400 });
    expect(fetchMock).toHaveBeenCalledTimes(MAX_REQUESTS_PER_CALL);
    expect(bodyOf(fetchMock, 0)).toMatchObject({
      temperature: 0.3,
      response_format: { type: "json_object" },
    });
    expect(bodyOf(fetchMock, 1)).not.toHaveProperty("temperature");
    expect(bodyOf(fetchMock, 1)).toHaveProperty("response_format");

    const second = await client.generateCompletion(
      turn({ responseFormat: "json" }),
    );
    expect(second.content).toBe('{"ok":true}');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(bodyOf(fetchMock, 2)).not.toHaveProperty("temperature");
    expect(bodyOf(fetchMock, 2)).not.toHaveProperty("response_format");
  });

  it("keeps response_format when only temperature is refused", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(errReply(400, ANTHROPIC_SAMPLING_REFUSED))
      .mockResolvedValue(okJson('{"ok":true}'));
    vi.stubGlobal("fetch", fetchMock);

    const client = local("anthropic/claude-opus-4-7");
    await client.generateCompletion(turn({ responseFormat: "json" }));

    expect(bodyOf(fetchMock, 1)).not.toHaveProperty("temperature");
    expect(bodyOf(fetchMock, 1).response_format).toEqual({
      type: "json_object",
    });
  });

  it("retries streaming without temperature on 400 and remembers for later streams", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(errReply(400, ANTHROPIC_TEMP_DEPRECATED))
      .mockResolvedValueOnce(okSse(["Hel", "lo"]))
      .mockResolvedValueOnce(okSse(["Again"]));
    vi.stubGlobal("fetch", fetchMock);

    const client = local("anthropic/claude-opus-4-7");
    const deltas: string[] = [];
    const first = await client.generateCompletionStream(turn(), (d) =>
      deltas.push(d),
    );
    expect(first.content).toBe("Hello");
    expect(deltas).toEqual(["Hel", "lo"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bodyOf(fetchMock, 0)).toMatchObject({
      stream: true,
      temperature: 0.3,
    });
    expect(bodyOf(fetchMock, 1)).toHaveProperty("stream", true);
    expect(bodyOf(fetchMock, 1)).not.toHaveProperty("temperature");

    const secondDeltas: string[] = [];
    const second = await client.generateCompletionStream(turn(), (d) =>
      secondDeltas.push(d),
    );
    expect(second.content).toBe("Again");
    expect(secondDeltas).toEqual(["Again"]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(bodyOf(fetchMock, 2)).toHaveProperty("stream", true);
    expect(bodyOf(fetchMock, 2)).not.toHaveProperty("temperature");
  });

  it("learns temperature then response_format on the streaming path within the retry budget", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(errReply(422, PYDANTIC_422_TEMP))
      .mockResolvedValueOnce(errReply(400, RESPONSE_FORMAT_REFUSED))
      .mockResolvedValueOnce(okSse(['{"ok":true}']));
    vi.stubGlobal("fetch", fetchMock);

    const client = local("anthropic/claude-opus-4-7");
    await expect(
      client.generateCompletionStream(
        turn({ responseFormat: "json" }),
        () => {},
      ),
    ).rejects.toMatchObject({ httpStatus: 400 });
    expect(fetchMock).toHaveBeenCalledTimes(MAX_REQUESTS_PER_CALL);
    expect(bodyOf(fetchMock, 1)).toHaveProperty("stream", true);
    expect(bodyOf(fetchMock, 1)).not.toHaveProperty("temperature");
    expect(bodyOf(fetchMock, 1)).toHaveProperty("response_format");

    const deltas: string[] = [];
    const second = await client.generateCompletionStream(
      turn({ responseFormat: "json" }),
      (d) => deltas.push(d),
    );
    expect(second.content).toBe('{"ok":true}');
    expect(deltas).toEqual(['{"ok":true}']);
    expect(bodyOf(fetchMock, 2)).toHaveProperty("stream", true);
    expect(bodyOf(fetchMock, 2)).not.toHaveProperty("temperature");
    expect(bodyOf(fetchMock, 2)).not.toHaveProperty("response_format");
  });
});

describe("OpenAIClient — temperature refusal", () => {
  const gateway = (model: string, baseUrl = GATEWAY) =>
    new OpenAIClient({
      apiKey: "k",
      model,
      baseUrl,
      providerType: "openai-compatible",
    });

  it.each([
    ["HTTP 400", 400, ANTHROPIC_TEMP_DEPRECATED],
    ["HTTP 422", 422, PYDANTIC_422_TEMP],
  ])(
    "retries once without temperature on %s and omits it on the next call",
    async (_label, status, body) => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(errReply(status, body))
        .mockResolvedValue(okJson('{"ok":true}'));
      vi.stubGlobal("fetch", fetchMock);

      const client = gateway("anthropic/claude-opus-4-7");
      const first = await client.generateCompletion(turn({ seed: 7 }));
      const second = await client.generateCompletion(turn({ seed: 7 }));

      expect(first.content).toBe('{"ok":true}');
      expect(second.content).toBe('{"ok":true}');
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(bodyOf(fetchMock, 0)).toMatchObject({
        temperature: 0.3,
        seed: 7,
        max_tokens: 1000,
      });
      expect(bodyOf(fetchMock, 1)).not.toHaveProperty("temperature");
      expect(bodyOf(fetchMock, 1)).toMatchObject({ seed: 7, max_tokens: 1000 });
      expect(bodyOf(fetchMock, 2)).not.toHaveProperty("temperature");
    },
  );

  it("keeps sending temperature for another model on the same endpoint", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(errReply(400, ANTHROPIC_SAMPLING_REFUSED))
      .mockResolvedValue(okJson("ok"));
    vi.stubGlobal("fetch", fetchMock);

    await gateway("anthropic/claude-opus-4-7").generateCompletion(turn());
    await gateway("anthropic/claude-sonnet-4-6").generateCompletion(turn());

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(bodyOf(fetchMock, 1)).not.toHaveProperty("temperature");
    expect(bodyOf(fetchMock, 2)).toHaveProperty("temperature", 0.3);
  });

  it("reports an unrelated 400 unchanged even when user text mentions temperature", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(errReply(400, USER_TEMP_400))
      .mockResolvedValueOnce(okJson("ok"));
    vi.stubGlobal("fetch", fetchMock);

    const client = gateway("anthropic/claude-opus-4-7");
    await expect(client.generateCompletion(turn())).rejects.toMatchObject({
      httpStatus: 400,
      upstream: "openai-compatible",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await client.generateCompletion(turn());
    expect(bodyOf(fetchMock, 1)).toHaveProperty("temperature", 0.3);
  });

  it("learns temperature then response_format within the bounded retry", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(errReply(400, ANTHROPIC_TEMP_DEPRECATED))
      .mockResolvedValueOnce(errReply(400, RESPONSE_FORMAT_REFUSED))
      .mockResolvedValueOnce(okJson('{"ok":true}'));
    vi.stubGlobal("fetch", fetchMock);

    const client = gateway("anthropic/claude-opus-4-7");
    await expect(
      client.generateCompletion(turn({ responseFormat: "json" })),
    ).rejects.toMatchObject({ httpStatus: 400 });
    expect(fetchMock).toHaveBeenCalledTimes(MAX_REQUESTS_PER_CALL);
    expect(bodyOf(fetchMock, 0)).toMatchObject({
      temperature: 0.3,
      response_format: { type: "json_object" },
    });
    expect(bodyOf(fetchMock, 1)).not.toHaveProperty("temperature");
    expect(bodyOf(fetchMock, 1)).toHaveProperty("response_format");

    const second = await client.generateCompletion(
      turn({ responseFormat: "json" }),
    );
    expect(second.content).toBe('{"ok":true}');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(bodyOf(fetchMock, 2)).not.toHaveProperty("temperature");
    expect(bodyOf(fetchMock, 2)).not.toHaveProperty("response_format");
  });

  it("keeps response_format when only temperature is refused", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(errReply(400, ANTHROPIC_SAMPLING_REFUSED))
      .mockResolvedValue(okJson('{"ok":true}'));
    vi.stubGlobal("fetch", fetchMock);

    const client = gateway("anthropic/claude-opus-4-7");
    await client.generateCompletion(turn({ responseFormat: "json" }));

    expect(bodyOf(fetchMock, 1)).not.toHaveProperty("temperature");
    expect(bodyOf(fetchMock, 1).response_format).toEqual({
      type: "json_object",
    });
  });

  it("does not retry when the request did not send temperature", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(errReply(400, ANTHROPIC_SAMPLING_REFUSED));
    vi.stubGlobal("fetch", fetchMock);

    const canonical = new OpenAIClient({
      apiKey: "sk-key",
      model: "gpt-5.4",
      baseUrl: "https://api.openai.com/v1",
    });
    await expect(canonical.generateCompletion(turn())).rejects.toMatchObject({
      httpStatus: 400,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
