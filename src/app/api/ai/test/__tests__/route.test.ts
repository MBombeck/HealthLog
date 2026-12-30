import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// Mocks must be hoisted before importing the route.
const caller = vi.hoisted(() => ({ role: "USER" }));
vi.mock("@/lib/api-handler", () => ({
  apiHandler: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
  requireAuth: vi.fn(async () => ({
    user: { id: "u-1", role: caller.role },
    session: { id: "s-1" },
    authMethod: "cookie",
  })),
}));

vi.mock("@/lib/ai/provider", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/ai/provider")>(
      "@/lib/ai/provider",
    );
  return {
    ...actual,
    resolveProviderForTest: vi.fn(),
  };
});

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));

vi.mock("@/lib/ai/coach/budget", () => ({
  buildDateKey: () => "2026-01-01",
  reserveBudget: vi.fn(async () => ({
    allowed: true,
    reserved: 32,
    totalAfter: 32,
    owner: "operator" as const,
    operatorAfter: 32,
  })),
  reconcileSpend: vi.fn(async () => undefined),
  resolveDailyCap: () => 200_000,
  resolveDailyCapFor: () => 200_000,
  resolveCostOwner: () => "operator" as const,
}));

vi.mock("@/lib/logging/context", () => ({
  annotate: vi.fn(),
}));

vi.mock("@/lib/feature-flags", () => ({
  loadAssistantSwitches: vi.fn(async () => ({
    enabled: true,
    coach: true,
    briefing: true,
    insightStatus: true,
    documentAi: true,
  })),
}));

import { POST } from "../route";
import type { AIProvider, CompletionResult } from "@/lib/ai/types";
import { resolveProviderForTest } from "@/lib/ai/provider";
import { loadAssistantSwitches } from "@/lib/feature-flags";

beforeEach(() => {
  caller.role = "USER";
  vi.resetAllMocks();
  vi.mocked(resolveProviderForTest).mockReset();
});

interface ApiErrorEnvelope {
  data: null;
  error: string;
}

interface ApiSuccessEnvelope<T> {
  data: T;
  error: null;
}

function emptyRequest(): Request {
  return new Request("http://localhost/api/ai/test", {
    method: "POST",
    headers: { "content-length": "0" },
  });
}

function jsonRequest(body: unknown): Request {
  const text = JSON.stringify(body);
  return new Request("http://localhost/api/ai/test", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "content-length": String(text.length),
    },
    body: text,
  });
}

interface TestFailureEnvelope {
  data: {
    ok: false;
    providerType: string;
    reasonCode:
      | "credentials"
      | "rate_limited"
      | "server_error"
      | "bad_request"
      | "unreachable";
    reason: string;
    httpStatus: number | null;
  };
  error: null;
}

// audit: /api/ai/test was returning provider err.message + bodyExcerpt
// directly to the client, leaking provider URLs / partial keys / internal
// headers. Server now logs full details via annotate() and responds with
// a categorised, secret-free reason.
//
// This route MUST NEVER return a 5xx: a 5xx origin response is rewritten
// by Cloudflare to its own HTML error page, so the browser's res.json()
// crashes with `Unexpected token '<', "<!DOCTYPE "`. Every provider-call
// failure returns HTTP 200 with `{ ok:false, reason }` the client shows
// verbatim.
describe("POST /api/ai/test — provider error leak guard + non-5xx contract", () => {
  function makeProviderThatThrows(
    err: Error & { httpStatus?: number; bodyExcerpt?: string },
  ) {
    vi.mocked(resolveProviderForTest).mockResolvedValue({
      type: "openai",
      generateCompletion: vi.fn(async () => {
        throw err;
      }),
    } as never);
  }

  it("never returns a 5xx and does not echo provider err.message back to the client", async () => {
    const err = Object.assign(
      new Error("OpenAI 401 from https://api.openai.com/v1 sk-leaked-key"),
      {
        httpStatus: 401 as const,
        bodyExcerpt: '{"error":"invalid api key sk-secret"}',
      },
    );
    makeProviderThatThrows(err);

    const response = await POST(emptyRequest() as never);
    // Always JSON-parseable, never a 5xx (the Cloudflare HTML-rewrite
    // root cause of "Unexpected token '<'…").
    expect(response.status).toBe(200);
    const body = (await response.json()) as TestFailureEnvelope;
    expect(body.data.ok).toBe(false);
    expect(body.data.reasonCode).toBe("credentials");
    // The stable machine code must itself be secret-free.
    expect(body.data.reasonCode).not.toMatch(/sk-/);
    expect(body.data.reason).not.toMatch(/sk-/);
    expect(body.data.reason).not.toMatch(/api\.openai\.com/);
    expect(body.data.reason).not.toMatch(/invalid api key/i);
    expect(body.data.reason).toMatch(/re-authenticate/i);
  });

  it("reclassifies a 5xx whose body signals an invalidated session as a credential failure", async () => {
    // The shape an operator hit: re-auth, gateway answers 500 with
    // "authentication token has been invalidated" instead of a 401.
    makeProviderThatThrows(
      Object.assign(new Error("upstream 500"), {
        httpStatus: 500 as const,
        bodyExcerpt:
          '{"error":{"message":"Your authentication token has been invalidated. Please try signing in again."}}',
      }),
    );
    const response = await POST(emptyRequest() as never);
    expect(response.status).toBe(200);
    const body = (await response.json()) as TestFailureEnvelope;
    expect(body.data.ok).toBe(false);
    expect(body.data.reasonCode).toBe("credentials");
    expect(body.data.reason).toMatch(/re-authenticate/i);
  });

  it("categorises a 429 rate-limit", async () => {
    makeProviderThatThrows(
      Object.assign(new Error("429 from openai"), { httpStatus: 429 as const }),
    );
    const response = await POST(emptyRequest() as never);
    expect(response.status).toBe(200);
    const body = (await response.json()) as TestFailureEnvelope;
    expect(body.data.reasonCode).toBe("rate_limited");
    expect(body.data.reason).toMatch(/rate-limited/i);
  });

  it("categorises a plain 5xx provider server error (no auth signal)", async () => {
    makeProviderThatThrows(
      Object.assign(new Error("503 upstream"), { httpStatus: 503 as const }),
    );
    const response = await POST(emptyRequest() as never);
    expect(response.status).toBe(200);
    const body = (await response.json()) as TestFailureEnvelope;
    expect(body.data.reasonCode).toBe("server_error");
    expect(body.data.reason).toMatch(/server error/i);
  });

  it("categorises a network/timeout failure", async () => {
    makeProviderThatThrows(new Error("ECONNRESET"));
    const response = await POST(emptyRequest() as never);
    expect(response.status).toBe(200);
    const body = (await response.json()) as TestFailureEnvelope;
    expect(body.data.reasonCode).toBe("unreachable");
    expect(body.data.reason).toMatch(/could not reach/i);
  });

  // v1.28.28 (#470) — a 4xx means the endpoint ANSWERED and rejected the
  // request shape / model name; lumping it into "unreachable" sent operators
  // debugging connectivity when the fix was the model field or a gateway's
  // parameter strictness.
  it("categorises a 400 as bad_request, not unreachable", async () => {
    makeProviderThatThrows(
      Object.assign(new Error("Local AI request failed (400)"), {
        httpStatus: 400 as const,
        bodyExcerpt: '{"error":{"message":"unknown model: llama9"}}',
      }),
    );
    const response = await POST(emptyRequest() as never);
    expect(response.status).toBe(200);
    const body = (await response.json()) as TestFailureEnvelope;
    expect(body.data.reasonCode).toBe("bad_request");
    expect(body.data.reason).toMatch(/HTTP 400/);
    expect(body.data.reason).toMatch(/not connectivity/i);
    expect(body.data.httpStatus).toBe(400);
    // Still secret-free: the upstream body excerpt is never echoed.
    expect(body.data.reason).not.toMatch(/llama9/);
  });

  it("categorises a 404 (wrong path / model route) as bad_request", async () => {
    makeProviderThatThrows(
      Object.assign(new Error("Local AI request failed (404)"), {
        httpStatus: 404 as const,
      }),
    );
    const response = await POST(emptyRequest() as never);
    const body = (await response.json()) as TestFailureEnvelope;
    expect(body.data.reasonCode).toBe("bad_request");
    expect(body.data.httpStatus).toBe(404);
  });
});

// Gemini's OpenAI-compatible endpoint: thinking cannot be switched off on its
// current models and spends the same output allowance as the answer, and its
// error bodies arrive as a one-element array.
describe("POST /api/ai/test — what real use sends, and the provider's words", () => {
  const GEMINI_402 =
    '[{"error":{"code":402,"message":"Your prepayment credits are depleted. Please go to AI Studio to manage your project and billing.","status":"RESOURCE_EXHAUSTED"}}]';

  function asAdmin() {
    caller.role = "ADMIN";
  }

  function operatorKey(
    generateCompletion: AIProvider["generateCompletion"],
  ): AIProvider {
    return { type: "admin-key", generateCompletion };
  }

  function providerThatThrows(err: Error) {
    vi.mocked(resolveProviderForTest).mockResolvedValue(
      operatorKey(async () => {
        throw err;
      }),
    );
  }

  it("gives the probe a Coach turn's output budget", async () => {
    const answer: CompletionResult = {
      content: '{"ok":true}',
      providerType: "admin-key",
      model: "gemini-4-hydrogen",
      tokensUsed: 180,
    };
    const generateCompletion = vi.fn<AIProvider["generateCompletion"]>(
      async () => answer,
    );
    vi.mocked(resolveProviderForTest).mockResolvedValue(
      operatorKey(generateCompletion),
    );
    const response = await POST(new NextRequest(emptyRequest()));
    const body = (await response.json()) as { data: { ok: boolean } };
    expect(body.data.ok).toBe(true);
    expect(generateCompletion.mock.calls[0][0].maxTokens).toBe(600);
  });

  it("passes a Gemini error message to an admin, sanitised", async () => {
    asAdmin();
    providerThatThrows(
      Object.assign(new Error("OpenAI request failed (402)"), {
        httpStatus: 402,
        bodyExcerpt: GEMINI_402,
      }),
    );
    const response = await POST(new NextRequest(emptyRequest()));
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { reasonCode: string; providerMessage?: string };
    };
    expect(body.data.reasonCode).toBe("bad_request");
    expect(body.data.providerMessage).toBe(
      "Your prepayment credits are depleted. Please go to AI Studio to manage your project and billing.",
    );
  });

  it("redacts a key the provider echoes", async () => {
    asAdmin();
    const key = ["AIza", "Sy", "A".repeat(33)].join("");
    providerThatThrows(
      Object.assign(new Error("OpenAI request failed (400)"), {
        httpStatus: 400,
        bodyExcerpt: `[{"error":{"code":400,"message":"API key not valid: ${key}"}}]`,
      }),
    );
    const response = await POST(new NextRequest(emptyRequest()));
    const body = (await response.json()) as {
      data: { providerMessage?: string };
    };
    expect(body.data.providerMessage).toBe("API key not valid: [REDACTED]");
  });

  it("keeps the provider's words from a caller who is not an admin", async () => {
    providerThatThrows(
      Object.assign(new Error("OpenAI request failed (402)"), {
        httpStatus: 402,
        bodyExcerpt: GEMINI_402,
      }),
    );
    const response = await POST(new NextRequest(emptyRequest()));
    const body = (await response.json()) as {
      data: { providerMessage?: string };
    };
    expect(body.data.providerMessage).toBeUndefined();
  });

  describe("the tools the Coach needs (#2321)", () => {
    const answer = {
      content: '{"ok":true}',
      tokensUsed: 12,
      model: "m",
      providerType: "admin-key",
    };
    function providerWhoseToolCall(second: () => Promise<unknown>, extra = {}) {
      const generateCompletion = vi
        .fn()
        .mockResolvedValueOnce(answer)
        .mockImplementationOnce(second);
      vi.mocked(resolveProviderForTest).mockResolvedValue({
        type: "admin-key",
        generateCompletion,
        ...extra,
      } as unknown as AIProvider);
      return generateCompletion;
    }
    const refuse = (error: object) => async () => {
      throw Object.assign(new Error("refused"), error);
    };
    const run = async () =>
      (await (await POST(emptyRequest() as NextRequest)).json()).data;

    it("fails for a model that answers but refuses a request with tools", async () => {
      providerWhoseToolCall(refuse({ httpStatus: 400 }));
      expect(await run()).toMatchObject({
        ok: false,
        reasonCode: "tools_refused",
      });
    });

    it("sends one tool, and passes on a tool call or an answer without text", async () => {
      const call = providerWhoseToolCall(async () => ({
        ...answer,
        content: "",
        toolCalls: [{ id: "c", name: "report_ready", arguments: "{}" }],
      }));
      expect(await run()).toMatchObject({ ok: true });
      expect(call.mock.calls[1][0].tools).toHaveLength(1);

      providerWhoseToolCall(refuse({ httpStatus: 0, kind: "empty_response" }));
      expect(await run()).toMatchObject({ ok: true });
    });

    it("books the answered call when the tool call after it is refused", async () => {
      const { reconcileSpend } = await import("@/lib/ai/coach/budget");
      vi.mocked(reconcileSpend).mockClear();
      providerWhoseToolCall(refuse({ httpStatus: 400 }));
      await run();
      expect(reconcileSpend).toHaveBeenCalledWith(
        "u-1",
        32,
        answer.tokensUsed,
        "2026-01-01",
        0,
        { servedBy: "admin-openai", reservedOwner: "operator" },
      );
    });

    it("keeps a rate limit a rate limit", async () => {
      providerWhoseToolCall(refuse({ httpStatus: 429 }));
      expect(await run()).toMatchObject({ reasonCode: "rate_limited" });
    });

    it("does not ask a provider that takes no tools", async () => {
      const call = providerWhoseToolCall(refuse({ httpStatus: 400 }), {
        supportsTools: false,
      });
      expect(await run()).toMatchObject({ ok: true });
      expect(call).toHaveBeenCalledTimes(1);
    });
  });

  it("calls an empty answer a model matter, not an unreachable host", async () => {
    providerThatThrows(
      Object.assign(new Error("OpenAI returned empty content"), {
        httpStatus: 0,
        kind: "reasoning_only",
      }),
    );
    const response = await POST(new NextRequest(emptyRequest()));
    const body = (await response.json()) as TestFailureEnvelope;
    expect(body.data.reasonCode).toBe("bad_request");
    expect(body.data.reason).toMatch(/without any text/);
    expect(body.data.httpStatus).toBeNull();
  });
});

// v1.4: the dropdown in /settings was not honoured — the test always
// ran against the SAVED provider (the maintainer reported "wirft was Komisches raus").
// The route now accepts a JSON override body and forwards the user's
// unsaved selection to resolveProviderForTest().
describe("POST /api/ai/test — dropdown-aware override", () => {
  function makeProviderThatSucceeds(model: string) {
    vi.mocked(resolveProviderForTest).mockResolvedValue({
      type: "anthropic",
      generateCompletion: vi.fn(async () => ({
        content: '{"ok":true}',
        providerType: "anthropic",
        model,
        tokensUsed: 5,
      })),
    } as never);
  }

  it("forwards a dropdown override to resolveProviderForTest", async () => {
    makeProviderThatSucceeds("claude-3-5-sonnet-latest");
    const response = await POST(
      jsonRequest({
        provider: "ANTHROPIC",
        model: "claude-3-5-sonnet-latest",
      }) as never,
    );
    expect(response.status).toBe(200);
    expect(resolveProviderForTest).toHaveBeenCalledWith("u-1", {
      provider: "ANTHROPIC",
      model: "claude-3-5-sonnet-latest",
    });
    const body = (await response.json()) as ApiSuccessEnvelope<{
      providerType: string;
      model: string;
    }>;
    expect(body.data.providerType).toBe("anthropic");
    expect(body.data.model).toBe("claude-3-5-sonnet-latest");
  });

  it("forwards the gateway's own override fields (#470)", async () => {
    makeProviderThatSucceeds("anthropic/claude-sonnet-4-6");
    const response = await POST(
      jsonRequest({
        provider: "OPENAI_COMPATIBLE",
        compatBaseUrl: "https://litellm.example.com/v1",
        compatKey: "gateway-secret",
        compatModel: "anthropic/claude-sonnet-4-6",
      }) as never,
    );
    expect(response.status).toBe(200);
    // The gateway's fields travel under their own names — the pinned OpenAI
    // arm reads `baseUrl` / `openaiKey` and must not be reachable from here.
    expect(resolveProviderForTest).toHaveBeenCalledWith("u-1", {
      provider: "OPENAI_COMPATIBLE",
      compatBaseUrl: "https://litellm.example.com/v1",
      compatKey: "gateway-secret",
      compatModel: "anthropic/claude-sonnet-4-6",
    });
  });

  it("rejects unknown provider values with 422", async () => {
    const response = await POST(
      jsonRequest({ provider: "MALICIOUS" }) as never,
    );
    expect(response.status).toBe(422);
    expect(resolveProviderForTest).not.toHaveBeenCalled();
  });

  it("uses the persisted config when the body is empty", async () => {
    makeProviderThatSucceeds("claude-3-5-sonnet-latest");
    const response = await POST(emptyRequest() as never);
    expect(response.status).toBe(200);
    expect(resolveProviderForTest).toHaveBeenCalledWith("u-1", {});
  });

  it("surfaces config errors as the same status as the resolver throws", async () => {
    const { AITestConfigError } = await import("@/lib/ai/provider");
    vi.mocked(resolveProviderForTest).mockRejectedValueOnce(
      new AITestConfigError(
        422,
        "Anthropic API key not configured",
        "anthropic_key_missing",
      ),
    );
    const response = await POST(
      jsonRequest({ provider: "ANTHROPIC" }) as never,
    );
    expect(response.status).toBe(422);
    const body = (await response.json()) as ApiErrorEnvelope;
    expect(body.error).toBe("Anthropic API key not configured");
  });

  it("names what is missing in the 422's errorCode (#1417)", async () => {
    const { AITestConfigError } = await import("@/lib/ai/provider");
    vi.mocked(resolveProviderForTest).mockRejectedValueOnce(
      new AITestConfigError(
        422,
        "Local provider requires a base URL",
        "local_base_url_missing",
      ),
    );
    const response = await POST(
      new NextRequest(jsonRequest({ provider: "LOCAL" })),
    );
    expect(response.status).toBe(422);
    const body = (await response.json()) as {
      meta?: { errorCode?: string };
    };
    expect(body.meta?.errorCode).toBe("ai_test.local_base_url_missing");
  });
});

/**
 * Cost ceiling. The 5/min bucket bounded burst rate but nothing cumulative —
 * sustained, it permits ~7 200 probes a day, and with an empty body this route
 * resolves the SAME provider chain generation uses, which can be the
 * operator's own credential. So the surface could reach the operator's key
 * indefinitely with no daily ceiling and no ledger entry at all.
 */
describe("POST /api/ai/test — daily ceiling + ledger", () => {
  function okProvider() {
    vi.mocked(resolveProviderForTest).mockResolvedValue({
      type: "anthropic",
      generateCompletion: vi.fn(async () => ({
        content: '{"ok":true}',
        providerType: "anthropic",
        model: "claude-3-5-sonnet-latest",
        tokensUsed: 5,
      })),
    } as never);
  }

  it("refuses once the per-user daily probe limit is spent", async () => {
    const { checkRateLimit } = await import("@/lib/rate-limit");
    okProvider();
    // Burst bucket fine, cumulative daily bucket exhausted.
    vi.mocked(checkRateLimit)
      .mockResolvedValueOnce({ allowed: true } as never)
      .mockResolvedValueOnce({ allowed: false } as never);

    const response = await POST(emptyRequest() as never);

    expect(response.status).toBe(429);
    // Refused before any provider egress.
    expect(resolveProviderForTest).not.toHaveBeenCalled();
  });

  it("refuses when the day's token budget is already exhausted", async () => {
    const { reserveBudget } = await import("@/lib/ai/coach/budget");
    const generateCompletion = vi.fn();
    vi.mocked(resolveProviderForTest).mockResolvedValue({
      type: "admin-key",
      generateCompletion,
    } as never);
    vi.mocked(reserveBudget).mockResolvedValueOnce({
      allowed: false,
      reserved: 32,
      totalAfter: 200_000,
    } as never);

    const response = await POST(emptyRequest() as never);

    expect(response.status).toBe(429);
    expect(generateCompletion).not.toHaveBeenCalled();
    const body = (await response.json()) as { meta?: { errorCode?: string } };
    expect(body.meta?.errorCode).toBe("ai.budget.exceeded");
  });

  it("records a successful probe on the ledger", async () => {
    const { reconcileSpend } = await import("@/lib/ai/coach/budget");
    okProvider();

    await POST(emptyRequest() as never);

    expect(reconcileSpend).toHaveBeenCalledWith(
      "u-1",
      32,
      expect.any(Number),
      "2026-01-01",
      0,
      { servedBy: expect.any(String), reservedOwner: "operator" },
    );
  });
});

describe("POST /api/ai/test — the operator's master switch and typed refusals", () => {
  it("refuses with the master's code when AI is off on the server, before any provider resolves", async () => {
    vi.mocked(loadAssistantSwitches).mockResolvedValueOnce({
      enabled: false,
      coach: false,
      briefing: false,
      insightStatus: false,
      documentAi: false,
    });
    const response = await POST(emptyRequest() as never);
    expect(response.status).toBe(403);
    const body = (await response.json()) as { meta: Record<string, unknown> };
    expect(body.meta).toEqual({
      errorCode: "assistant.disabled.enabled",
      reason: "operator_disabled",
    });
    expect(resolveProviderForTest).not.toHaveBeenCalled();
  });

  it("fails closed, without a 5xx, when the switches cannot be read", async () => {
    vi.mocked(loadAssistantSwitches).mockResolvedValueOnce(null);
    const response = await POST(emptyRequest() as never);
    expect(response.status).toBeLessThan(500);
    const body = (await response.json()) as { meta: Record<string, unknown> };
    expect(body.meta).toEqual({
      errorCode: "ai.unavailable",
      reason: "check_failed",
    });
    expect(resolveProviderForTest).not.toHaveBeenCalled();
  });

  it("names a missing provider", async () => {
    vi.mocked(resolveProviderForTest).mockResolvedValue({
      type: "none",
    } as never);
    const response = await POST(emptyRequest() as never);
    expect(response.status).toBe(422);
    const body = (await response.json()) as { meta: Record<string, unknown> };
    expect(body.meta).toEqual({
      errorCode: "ai.provider.none",
      reason: "no_provider",
    });
  });
});
