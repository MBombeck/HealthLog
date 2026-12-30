import { describe, it, expect, vi, beforeEach } from "vitest";

// Mocks must be hoisted before importing the route.
// The read-merge-write runs under the account's row lock; here the
// transaction client is the mocked one.
vi.mock("@/lib/user-row-lock", async () => {
  const { prisma } = await import("@/lib/db");
  return {
    withUserRowLock: (_userId: string, fn: (tx: unknown) => unknown) =>
      fn(prisma),
    lockUserRow: async () => {},
  };
});

vi.mock("@/lib/api-handler", () => ({
  apiHandler: <T extends (...args: unknown[]) => unknown>(fn: T) => fn,
  requireAuth: vi.fn(async () => ({
    user: { id: "u-1" },
    session: { id: "s-1" },
  })),
  HttpError: class HttpError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  },
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/crypto", () => ({
  decrypt: vi.fn((v: string) => `dec:${v}`),
  encrypt: vi.fn((v: string) => `enc:${v}`),
}));

vi.mock("@/lib/ai/provider", () => ({
  resolveProviderAvailability: vi.fn(),
}));

vi.mock("@/lib/validations/notifications", () => ({
  isPublicUrl: vi.fn(() => true),
}));

vi.mock("@/lib/ai/local-host-allowlist", () => ({
  isLocalAiHostAllowed: vi.fn(() => false),
}));

vi.mock("@/lib/logging/context", () => ({
  annotate: vi.fn(),
}));

// v1.38.19 — the four preconditions the honest offer rides on.
vi.mock("@/lib/ai/server-provider-health", () => ({
  readServerProviderHealth: vi.fn(),
}));

vi.mock("@/lib/feature-flags", async () =>
  (
    await import("@/__tests__/helpers/assistant-switches-mock")
  ).mockAssistantSwitches(vi.fn()),
);

vi.mock("@/lib/sharing/provider-work-authority", () => ({
  providerWorkAuthorityForRecord: vi.fn(() => ({ origin: "owner" })),
  providerCredentialPolicy: vi.fn(() => "personal"),
}));

vi.mock("@/lib/ai/consent-guard", () => ({
  hasActiveConsentForSurface: vi.fn(),
}));

vi.mock("@/lib/auth/audit", () => ({
  auditLog: vi.fn(),
}));

vi.mock("@/lib/ai/provider-health-ledger", () => ({
  forgetProviderHealth: vi.fn(),
}));

vi.mock("@/lib/insights/status-negative-window", () => ({
  clearStatusNegativeWindows: vi.fn(),
}));

vi.mock("@/lib/ai/provider-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/provider-runner")>()),
  forgetLastWorkingProvider: vi.fn(),
}));

import { GET, PATCH } from "../route";
import { prisma } from "@/lib/db";
import { resolveProviderAvailability } from "@/lib/ai/provider";
import { isPublicUrl } from "@/lib/validations/notifications";
import { isLocalAiHostAllowed } from "@/lib/ai/local-host-allowlist";
import { readServerProviderHealth } from "@/lib/ai/server-provider-health";
import { getAssistantFlags } from "@/lib/feature-flags";
import { providerCredentialPolicy } from "@/lib/sharing/provider-work-authority";
import { hasActiveConsentForSurface } from "@/lib/ai/consent-guard";
import { auditLog } from "@/lib/auth/audit";
import { forgetProviderHealth } from "@/lib/ai/provider-health-ledger";
import { clearStatusNegativeWindows } from "@/lib/insights/status-negative-window";
import { forgetLastWorkingProvider } from "@/lib/ai/provider-runner";

function patchRequest(body: unknown): Request {
  return new Request("http://localhost/api/user/ai-provider", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

interface AiProviderResponse {
  data: {
    provider: string | null;
    aiAvailable: boolean;
    managedBy: "user" | "local" | "server" | null;
    hasAnthropicKey: boolean;
    hasOpenaiKey: boolean;
  };
  error: null;
}

beforeEach(() => {
  vi.resetAllMocks();
  // The shape every GET needs before a case narrows it: an owning caller on
  // an instance whose assistant surfaces are on, who has not consented yet.
  vi.mocked(readServerProviderHealth).mockResolvedValue("unknown");
  vi.mocked(getAssistantFlags).mockResolvedValue({
    enabled: true,
    coach: true,
    briefing: true,
    insightStatus: true,
    documentAi: true,
  });
  vi.mocked(providerCredentialPolicy).mockReturnValue("personal");
  vi.mocked(hasActiveConsentForSurface).mockResolvedValue(false);
});

describe("GET /api/user/ai-provider availability", () => {
  it("reports available + managedBy:user when the user holds a BYO key", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      aiProvider: "OPENAI",
      aiModel: "gpt-4o",
      aiLocalBaseUrl: null,
      aiAnthropicKeyEncrypted: null,
      aiLocalKeyEncrypted: null,
      aiOpenaiKeyEncrypted: "enc-openai",
    } as never);
    vi.mocked(resolveProviderAvailability).mockResolvedValue({
      aiAvailable: true,
      managedBy: "user",
    });

    const res = await (GET as () => Promise<Response>)();
    const body = (await res.json()) as AiProviderResponse;

    expect(vi.mocked(resolveProviderAvailability)).toHaveBeenCalledWith("u-1");
    expect(body.data.aiAvailable).toBe(true);
    expect(body.data.managedBy).toBe("user");
    expect(body.data.hasOpenaiKey).toBe(true);
  });

  it("reports available + managedBy:server when only an admin-managed provider exists", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      aiProvider: null,
      aiModel: null,
      aiLocalBaseUrl: null,
      aiAnthropicKeyEncrypted: null,
      aiLocalKeyEncrypted: null,
      aiOpenaiKeyEncrypted: null,
    } as never);
    vi.mocked(resolveProviderAvailability).mockResolvedValue({
      aiAvailable: true,
      managedBy: "server",
    });

    const res = await (GET as () => Promise<Response>)();
    const body = (await res.json()) as AiProviderResponse;

    // The user has no personal key, but the Coach must still surface.
    expect(body.data.provider).toBeNull();
    expect(body.data.hasOpenaiKey).toBe(false);
    expect(body.data.aiAvailable).toBe(true);
    expect(body.data.managedBy).toBe("server");
  });

  it("reports aiAvailable:false + managedBy:null when nothing is configured", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      aiProvider: null,
      aiModel: null,
      aiLocalBaseUrl: null,
      aiAnthropicKeyEncrypted: null,
      aiLocalKeyEncrypted: null,
      aiOpenaiKeyEncrypted: null,
    } as never);
    vi.mocked(resolveProviderAvailability).mockResolvedValue({
      aiAvailable: false,
      managedBy: null,
    });

    const res = await (GET as () => Promise<Response>)();
    const body = (await res.json()) as AiProviderResponse;

    expect(body.data.aiAvailable).toBe(false);
    expect(body.data.managedBy).toBeNull();
  });

  it("returns the v1.22 response timeout field", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      aiProvider: "OPENAI",
      aiModel: "gpt-4o",
      aiLocalBaseUrl: null,
      aiAnthropicKeyEncrypted: null,
      aiLocalKeyEncrypted: null,
      aiOpenaiKeyEncrypted: null,
      aiResponseTimeoutSeconds: 240,
    } as never);
    vi.mocked(resolveProviderAvailability).mockResolvedValue({
      aiAvailable: true,
      managedBy: "user",
    });

    const res = await (GET as () => Promise<Response>)();
    const body = (await res.json()) as {
      data: { responseTimeoutSeconds: number | null };
    };

    expect(body.data.responseTimeoutSeconds).toBe(240);
  });
});

describe("PATCH /api/user/ai-provider — v1.22 fields", () => {
  const patch = PATCH as (req: Request) => Promise<Response>;

  it("persists a valid response timeout", async () => {
    const res = await patch(patchRequest({ responseTimeoutSeconds: 120 }));
    expect(res.status).toBe(200);
    expect(vi.mocked(prisma.user.update)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ aiResponseTimeoutSeconds: 120 }),
      }),
    );
  });

  // Was `.rejects.toThrow(/between 10 and 600/)`. The route threw an
  // HttpError for this one field while every other bad value was skipped in
  // silence; it runs one Zod parse now, so the refusal is the standard
  // multi-issue 422 that every sibling route answers with.
  it("rejects an out-of-range response timeout", async () => {
    const res = await patch(patchRequest({ responseTimeoutSeconds: 5 }));
    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      meta?: { errorCode?: string };
      details?: { issues?: Array<{ path: string; message?: string }> };
    };
    expect(body.meta?.errorCode).toBe("ai_provider.invalid");
    const issue = body.details?.issues?.find(
      (i) => i.path === "responseTimeoutSeconds",
    );
    expect(issue?.message).toMatch(/between 10 and 600/);
    expect(vi.mocked(prisma.user.update)).not.toHaveBeenCalled();
  });

  it("clears the timeout when null is sent", async () => {
    await patch(patchRequest({ responseTimeoutSeconds: null }));
    expect(vi.mocked(prisma.user.update)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ aiResponseTimeoutSeconds: null }),
      }),
    );
  });
});

describe("PATCH /api/user/ai-provider — Coach budgets", () => {
  const patch = PATCH as (req: Request) => Promise<Response>;
  // The route selects only the columns it reads; the rest of the row is
  // never looked at, so a partial row stands in for it.
  type UserRow = Awaited<ReturnType<typeof prisma.user.findUnique>>;
  const userRow = (fields: Record<string, unknown>) =>
    fields as unknown as UserRow;

  it("merges a provider's budget into what is stored", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(
      userRow({ aiCoachBudgets: { "openai-compatible": { maxRounds: 6 } } }),
    );
    const res = await patch(
      patchRequest({ localCoachBudget: { snapshotChars: 6000 } }),
    );
    expect(res.status).toBe(200);
    expect(vi.mocked(prisma.user.update)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          aiCoachBudgets: {
            local: { snapshotChars: 6000 },
            "openai-compatible": { maxRounds: 6 },
          },
        }),
      }),
    );
  });

  it("refuses a budget outside its bounds", async () => {
    const res = await patch(
      patchRequest({ compatCoachBudget: { turnSeconds: 5 } }),
    );
    expect(res.status).toBe(422);
    expect(vi.mocked(prisma.user.update)).not.toHaveBeenCalled();
  });

  it("returns each provider's stored budget, clamped", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(
      userRow({
        aiProvider: "LOCAL",
        aiCoachBudgets: { local: { snapshotChars: 1 } },
      }),
    );
    vi.mocked(resolveProviderAvailability).mockResolvedValue({
      aiAvailable: true,
      managedBy: "user",
    });
    const res = await GET();
    const body = (await res.json()) as {
      data: {
        localCoachBudget: { snapshotChars?: number } | null;
        compatCoachBudget: unknown;
      };
    };
    expect(body.data.localCoachBudget).toEqual({ snapshotChars: 4000 });
    expect(body.data.compatCoachBudget).toBeNull();
  });
});

describe("PATCH /api/user/ai-provider — key changes are audited", () => {
  const patch = PATCH as (req: Request) => Promise<Response>;

  it("audits a removed key, naming its slot and never a value", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      aiAnthropicKeyEncrypted: "enc:old",
    } as never);
    const res = await patch(patchRequest({ anthropicKey: null }));
    expect(res.status).toBe(200);
    expect(vi.mocked(auditLog)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(auditLog)).toHaveBeenCalledWith(
      "user.ai-provider.key.remove",
      expect.objectContaining({
        userId: "u-1",
        details: { slot: "anthropic" },
      }),
    );
  });

  it("audits a stored key without its value", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      aiCompatKeyEncrypted: "enc:old",
    } as never);
    await patch(patchRequest({ openaiKey: "sk-test-123", compatKey: "" }));
    const calls = vi.mocked(auditLog).mock.calls;
    expect(calls.map(([action, opts]) => [action, opts?.details])).toEqual([
      ["user.ai-provider.key.set", { slot: "openai" }],
      ["user.ai-provider.key.remove", { slot: "openai-compatible" }],
    ]);
    expect(JSON.stringify(calls)).not.toContain("sk-test-123");
  });

  it("writes no remove audit for a slot that held no key", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      aiAnthropicKeyEncrypted: null,
    } as never);
    const res = await patch(patchRequest({ anthropicKey: null }));
    expect(res.status).toBe(200);
    expect(vi.mocked(auditLog)).not.toHaveBeenCalled();
  });

  it("writes no key audit for a change that touches no key", async () => {
    await patch(patchRequest({ responseTimeoutSeconds: 120 }));
    expect(vi.mocked(auditLog)).not.toHaveBeenCalled();
  });
});

// v1.33.1 (#470) — the OpenAI-compatible gateway writes three columns of its
// own. What matters at this layer: the SSRF floor applies to the gateway's
// base URL exactly as it does to the Local one, and the column is nobody
// else's — switching the active provider away must not hand a stale URL to a
// key-carrying provider, and must not silently discard the user's gateway
// either.
describe("PATCH /api/user/ai-provider — the gateway's own columns (#470)", () => {
  const patch = PATCH as (req: Request) => Promise<Response>;

  it("persists base URL, model and encrypted key", async () => {
    vi.mocked(isPublicUrl).mockReturnValue(true);
    const res = await patch(
      patchRequest({
        provider: "OPENAI_COMPATIBLE",
        compatBaseUrl: "https://litellm.example.com/v1",
        compatModel: "anthropic/claude-sonnet-4-6",
        compatKey: "gateway-secret",
      }),
    );
    expect(res.status).toBe(200);
    expect(vi.mocked(prisma.user.update)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          aiProvider: "OPENAI_COMPATIBLE",
          aiCompatBaseUrl: "https://litellm.example.com/v1",
          aiCompatModel: "anthropic/claude-sonnet-4-6",
          aiCompatKeyEncrypted: "enc:gateway-secret",
        }),
      }),
    );
  });

  it("starts background work afresh after a change to what answers (#1279)", async () => {
    // A provider benched for background work and notes backing off would
    // otherwise sit out a pause the old setup earned.
    vi.mocked(isPublicUrl).mockReturnValue(true);
    const res = await patch(
      patchRequest({
        provider: "OPENAI_COMPATIBLE",
        compatModel: "gpt-oss-120b",
      }),
    );
    expect(res.status).toBe(200);
    expect(vi.mocked(forgetProviderHealth).mock.calls.map((c) => c[0])).toEqual(
      expect.arrayContaining([
        { userId: "u-1", providerType: "openai-compatible" },
        { userId: "u-1", providerType: "local" },
      ]),
    );
    expect(clearStatusNegativeWindows).toHaveBeenCalledWith("u-1");
    // The provider that answered before no longer leads for the next hour.
    expect(forgetLastWorkingProvider).toHaveBeenCalledWith("u-1");
  });

  it("refuses a private base URL the operator has not allowlisted", async () => {
    vi.mocked(isPublicUrl).mockReturnValue(false);
    vi.mocked(isLocalAiHostAllowed).mockReturnValue(false);
    const res = await patch(
      patchRequest({ compatBaseUrl: "http://169.254.169.254/v1" }),
    );
    expect(res.status).toBe(422);
    expect(vi.mocked(prisma.user.update)).not.toHaveBeenCalled();
  });

  it("accepts a private base URL the operator allowlisted", async () => {
    vi.mocked(isPublicUrl).mockReturnValue(false);
    vi.mocked(isLocalAiHostAllowed).mockReturnValue(true);
    const res = await patch(
      patchRequest({ compatBaseUrl: "http://litellm.lan:4000/v1" }),
    );
    expect(res.status).toBe(200);
    expect(vi.mocked(prisma.user.update)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          aiCompatBaseUrl: "http://litellm.lan:4000/v1",
        }),
      }),
    );
  });

  it("leaves the gateway URL and Local's URL alone when the provider switches to OpenAI", async () => {
    vi.mocked(isPublicUrl).mockReturnValue(true);
    await patch(patchRequest({ provider: "OPENAI" }));
    const data = vi.mocked(prisma.user.update).mock.calls[0][0].data as Record<
      string,
      unknown
    >;
    // #1417 — each address belongs to one provider, and that provider is not
    // this one. Local's used to be cleared here, which wiped a working Local
    // setup; only the Local resolution reads it, so there is nothing for it
    // to redirect.
    expect(data).not.toHaveProperty("aiLocalBaseUrl");
    expect(data).not.toHaveProperty("aiLocalModel");
    expect(data).not.toHaveProperty("aiCompatBaseUrl");
  });
});

/**
 * A wrongly-typed field must be refused, not skipped.
 *
 * The route inspected the body key by key with `typeof` guards. A value of
 * the wrong type failed every guard and simply produced no entry in the
 * update object, so the write went ahead WITHOUT it and answered 200 — the
 * caller was told the save succeeded while the field they set was discarded.
 * A body of nothing but such keys fell through to "No valid fields", naming
 * none of them, which is the same silence with a worse message.
 */
describe("PATCH /api/user/ai-provider — wrongly-typed fields are named", () => {
  const patch = PATCH as (req: Request) => Promise<Response>;

  it.each([
    ["model", 42],
    ["baseUrl", true],
    ["compatModel", { nested: "object" }],
    ["anthropicKey", 12345],
    ["openaiKey", ["array"]],
    ["responseTimeoutSeconds", "120"],
  ])("refuses a %s of the wrong type and names its path", async (key, bad) => {
    const res = await patch(patchRequest({ [key]: bad }));
    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      meta?: { errorCode?: string };
      details?: { issues?: Array<{ path: string }> };
    };
    expect(body.meta?.errorCode).toBe("ai_provider.invalid");
    expect(body.details?.issues?.map((i) => i.path)).toContain(key);
    expect(vi.mocked(prisma.user.update)).not.toHaveBeenCalled();
  });

  it("refuses the whole write when one field of several is wrongly typed", async () => {
    vi.mocked(isPublicUrl).mockReturnValue(true);
    const res = await patch(
      patchRequest({ provider: "OPENAI", model: 42, openaiKey: "sk-real" }),
    );
    expect(res.status).toBe(422);
    // Partial application would have persisted the provider and dropped the
    // model, leaving the account in a state the caller never asked for.
    expect(vi.mocked(prisma.user.update)).not.toHaveBeenCalled();
  });

  it("refuses an unrecognised provider and names its path", async () => {
    const res = await patch(patchRequest({ provider: "GEMINI" }));
    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      details?: { issues?: Array<{ path: string }> };
    };
    expect(body.details?.issues?.map((i) => i.path)).toContain("provider");
  });

  it("never echoes a rejected credential back in the error body", async () => {
    const res = await patch(
      patchRequest({ anthropicKey: 12345, openaiKey: "sk-super-secret" }),
    );
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).not.toContain("sk-super-secret");
  });

  it("still answers 'No valid fields' for a body of nothing it knows", async () => {
    const res = await patch(patchRequest({ somethingElse: "value" }));
    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      error: string;
      meta?: { errorCode?: string };
    };
    expect(body.error).toBe("No valid fields");
    expect(body.meta?.errorCode).toBe("ai_provider.no_fields");
    expect(vi.mocked(prisma.user.update)).not.toHaveBeenCalled();
  });

  it("keeps accepting the three-state contract on a known field", async () => {
    vi.mocked(isPublicUrl).mockReturnValue(true);
    await patch(patchRequest({ model: "  gpt-4o  ", anthropicKey: "" }));
    expect(vi.mocked(prisma.user.update)).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          aiModel: "gpt-4o",
          aiAnthropicKeyEncrypted: null,
        }),
      }),
    );
    // An omitted key is untouched, not cleared.
    const data = vi.mocked(prisma.user.update).mock.calls[0][0].data as Record<
      string,
      unknown
    >;
    expect(data).not.toHaveProperty("aiOpenaiKeyEncrypted");
  });
});

describe("GET /api/user/ai-provider — the gateway's fields (#470)", () => {
  it("reports the base URL and model, and the key as presence only", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      aiProvider: "OPENAI_COMPATIBLE",
      aiModel: null,
      aiLocalBaseUrl: null,
      aiAnthropicKeyEncrypted: null,
      aiLocalKeyEncrypted: null,
      aiOpenaiKeyEncrypted: null,
      aiCompatBaseUrl: "https://litellm.example.com/v1",
      aiCompatKeyEncrypted: "enc-gateway",
      aiCompatModel: "anthropic/claude-sonnet-4-6",
      aiResponseTimeoutSeconds: null,
    } as never);
    vi.mocked(resolveProviderAvailability).mockResolvedValue({
      aiAvailable: true,
      managedBy: "user",
    });

    const res = await (GET as () => Promise<Response>)();
    const body = (await res.json()) as {
      data: {
        compatBaseUrl: string | null;
        compatModel: string | null;
        hasCompatKey: boolean;
      };
    };
    expect(body.data.compatBaseUrl).toBe("https://litellm.example.com/v1");
    expect(body.data.compatModel).toBe("anthropic/claude-sonnet-4-6");
    expect(body.data.hasCompatKey).toBe(true);
    expect(JSON.stringify(body)).not.toContain("enc-gateway");
  });
});

/**
 * #1417 — the Local provider's base URL and model are its own. Saving the
 * gateway used to clear Local's address, and the Local card, filled only while
 * Local was selected, then saved blanks over the rest.
 */
/** A user row with just the columns the route reads. */
type UserRow = NonNullable<Awaited<ReturnType<typeof prisma.user.findUnique>>>;
const userRow = (row: Partial<UserRow>): UserRow => row as UserRow;

describe("the Local provider's own base URL and model (#1417)", () => {
  const patch = PATCH as (req: Request) => Promise<Response>;

  beforeEach(() => {
    vi.mocked(prisma.user.update).mockReset();
    vi.mocked(prisma.user.findUnique).mockReset();
    vi.mocked(isPublicUrl).mockReturnValue(true);
  });

  function written(): Record<string, unknown> {
    return vi.mocked(prisma.user.update).mock.calls[0][0].data as Record<
      string,
      unknown
    >;
  }

  it("reads Local's address and model while the gateway is selected", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(
      userRow({
        aiProvider: "OPENAI_COMPATIBLE",
        aiModel: "gpt-4o",
        aiLocalBaseUrl: "https://ollama.example.com/v1",
        aiLocalModel: "gemma3:27b",
        aiAnthropicKeyEncrypted: null,
        aiLocalKeyEncrypted: "enc-local",
        aiOpenaiKeyEncrypted: null,
        aiCompatBaseUrl: "https://gateway.example.com/v1",
        aiCompatKeyEncrypted: null,
        aiCompatModel: "cloud",
        aiResponseTimeoutSeconds: null,
      }),
    );
    vi.mocked(resolveProviderAvailability).mockResolvedValue({
      aiAvailable: true,
      managedBy: "user",
    });
    const res = await (GET as () => Promise<Response>)();
    const body = (await res.json()) as {
      data: { model: string; baseUrl: string; localModel: string };
    };
    expect(body.data.baseUrl).toBe("https://ollama.example.com/v1");
    expect(body.data.localModel).toBe("gemma3:27b");
    // `model` stays the selected provider's.
    expect(body.data.model).toBe("gpt-4o");
  });

  it("reports Local's model as `model` while Local is selected", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(
      userRow({
        aiProvider: "LOCAL",
        aiModel: "gpt-4o",
        aiLocalBaseUrl: "https://ollama.example.com/v1",
        aiLocalModel: "gemma3:27b",
      }),
    );
    vi.mocked(resolveProviderAvailability).mockResolvedValue({
      aiAvailable: true,
      managedBy: "local",
    });
    const res = await (GET as () => Promise<Response>)();
    const body = (await res.json()) as { data: { model: string } };
    expect(body.data.model).toBe("gemma3:27b");
  });

  it("saves the Local card's model into Local's column, not the shared one", async () => {
    await patch(
      patchRequest({
        provider: "LOCAL",
        baseUrl: "https://ollama.example.com/v1",
        model: "gemma3:27b",
      }),
    );
    expect(written()).toMatchObject({
      aiProvider: "LOCAL",
      aiLocalBaseUrl: "https://ollama.example.com/v1",
      aiLocalModel: "gemma3:27b",
    });
    expect(written()).not.toHaveProperty("aiModel");
  });

  it("saves another provider's model into the shared column, leaving Local's alone", async () => {
    await patch(patchRequest({ provider: "ANTHROPIC", model: "claude" }));
    expect(written()).toMatchObject({ aiModel: "claude" });
    expect(written()).not.toHaveProperty("aiLocalModel");
    expect(written()).not.toHaveProperty("aiLocalBaseUrl");
  });

  it("routes a model without a provider by the saved provider", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(
      userRow({
        aiProvider: "LOCAL",
      }),
    );
    await patch(patchRequest({ model: "qwen2.5" }));
    expect(written()).toEqual({ aiLocalModel: "qwen2.5" });
  });

  it("keeps Local's address and model when the gateway is saved", async () => {
    await patch(
      patchRequest({
        provider: "OPENAI_COMPATIBLE",
        compatBaseUrl: "https://gateway.example.com/v1",
        compatModel: "cloud",
      }),
    );
    expect(written()).not.toHaveProperty("aiLocalBaseUrl");
    expect(written()).not.toHaveProperty("aiLocalModel");
  });
});

/**
 * v1.38.19 — the honest shared-provider offer.
 *
 * The setup flow's last screen used to promise that insights "work for you
 * right away" whenever `managedBy` said `server`. That is a presence read:
 * it knows a key is configured, never that it works, and it says nothing
 * about the consent receipt the egress actually needs. These three fields
 * are what makes the promise checkable — and every one of the five
 * preconditions below can only ever take the offer AWAY.
 */
describe("GET /api/user/ai-provider — the shared-provider offer", () => {
  function serverManaged(): void {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      aiProvider: null,
      aiModel: null,
      aiLocalBaseUrl: null,
      aiAnthropicKeyEncrypted: null,
      aiLocalKeyEncrypted: null,
      aiOpenaiKeyEncrypted: null,
      managedProfileAt: null,
    } as never);
    vi.mocked(resolveProviderAvailability).mockResolvedValue({
      aiAvailable: true,
      managedBy: "server",
    });
  }

  async function read(): Promise<{
    serverProviderHealth: string;
    serverProviderOffer: boolean;
    serverProviderConsent: boolean;
  }> {
    const res = await (GET as () => Promise<Response>)();
    const body = (await res.json()) as {
      data: {
        serverProviderHealth: string;
        serverProviderOffer: boolean;
        serverProviderConsent: boolean;
      };
    };
    return body.data;
  }

  it("offers the shared provider when it is demonstrably healthy and nothing forbids it", async () => {
    serverManaged();
    vi.mocked(readServerProviderHealth).mockResolvedValue("healthy");
    await expect(read()).resolves.toMatchObject({
      serverProviderHealth: "healthy",
      serverProviderOffer: true,
      serverProviderConsent: false,
    });
  });

  it.each(["unhealthy", "unknown"] as const)(
    "never offers on %s health — unknown is not a maybe",
    async (health) => {
      serverManaged();
      vi.mocked(readServerProviderHealth).mockResolvedValue(health);
      await expect(read()).resolves.toMatchObject({
        serverProviderHealth: health,
        serverProviderOffer: false,
      });
    },
  );

  it("never offers when the operator switched off everything the consent would unlock", async () => {
    serverManaged();
    vi.mocked(readServerProviderHealth).mockResolvedValue("healthy");
    vi.mocked(getAssistantFlags).mockResolvedValue({
      enabled: true,
      coach: false,
      briefing: false,
      insightStatus: true,
      documentAi: false,
    });
    await expect(read()).resolves.toMatchObject({
      serverProviderHealth: "healthy",
      serverProviderOffer: false,
    });
  });

  it.each(["coach", "briefing", "documentAi"] as const)(
    "still offers while the operator keeps %s on",
    async (open) => {
      serverManaged();
      vi.mocked(readServerProviderHealth).mockResolvedValue("healthy");
      vi.mocked(getAssistantFlags).mockResolvedValue({
        enabled: true,
        coach: false,
        briefing: false,
        insightStatus: false,
        documentAi: false,
        [open]: true,
      });
      await expect(read()).resolves.toMatchObject({
        serverProviderOffer: true,
      });
    },
  );

  it("reports no AI available while the operator's master switch is off, whatever is configured", async () => {
    serverManaged();
    vi.mocked(getAssistantFlags).mockResolvedValue({
      enabled: false,
      coach: false,
      briefing: false,
      insightStatus: false,
      documentAi: false,
    });
    await expect(read()).resolves.toMatchObject({
      aiAvailable: false,
      managedBy: "server",
      serverProviderOffer: false,
    });
  });

  it("never offers to a managed profile — a child's record does not consent for itself", async () => {
    serverManaged();
    vi.mocked(readServerProviderHealth).mockResolvedValue("healthy");
    vi.mocked(providerCredentialPolicy).mockReturnValue("operator-default");
    await expect(read()).resolves.toMatchObject({ serverProviderOffer: false });
  });

  it("stops offering once the user holds a receipt, and says the consent is on file", async () => {
    serverManaged();
    vi.mocked(readServerProviderHealth).mockResolvedValue("healthy");
    vi.mocked(hasActiveConsentForSurface).mockResolvedValue(true);
    await expect(read()).resolves.toMatchObject({
      serverProviderOffer: false,
      serverProviderConsent: true,
    });
  });

  it("never offers a provider the operator does not manage", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      aiProvider: "OPENAI",
      aiModel: null,
      aiLocalBaseUrl: null,
      aiAnthropicKeyEncrypted: null,
      aiLocalKeyEncrypted: null,
      aiOpenaiKeyEncrypted: "enc-openai",
      managedProfileAt: null,
    } as never);
    vi.mocked(resolveProviderAvailability).mockResolvedValue({
      aiAvailable: true,
      managedBy: "user",
    });
    vi.mocked(readServerProviderHealth).mockResolvedValue("healthy");
    await expect(read()).resolves.toMatchObject({ serverProviderOffer: false });
  });

  it("reads the health without probing anything", async () => {
    serverManaged();
    vi.mocked(readServerProviderHealth).mockResolvedValue("healthy");
    await read();
    expect(vi.mocked(readServerProviderHealth)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(readServerProviderHealth)).toHaveBeenCalledWith();
  });

  it("never offers on a demo instance, where the grant cannot be made", async () => {
    // The one tap posts `POST /api/consent/ai/web`, which the demo's edge
    // allowlist refuses — and should: the demo is one shared account, so a
    // receipt minted by one visitor would turn the operator's provider on
    // for every later one. Offering a button that can only 403 into a
    // generic toast is the misleading failure this screen exists to remove,
    // so the offer is withheld and the screen falls to its neutral panel.
    const previous = process.env.DEMO_MODE;
    process.env.DEMO_MODE = "true";
    try {
      serverManaged();
      vi.mocked(readServerProviderHealth).mockResolvedValue("healthy");
      await expect(read()).resolves.toMatchObject({
        serverProviderHealth: "healthy",
        serverProviderOffer: false,
      });
    } finally {
      if (previous === undefined) delete process.env.DEMO_MODE;
      else process.env.DEMO_MODE = previous;
    }
  });
});

// #1126 — the Local and gateway entries' reasoning setting, written from the
// provider forms onto the chain entry and read back from it.
describe("PATCH /api/user/ai-provider — reasoning setting (#1126)", () => {
  const patch = PATCH as (req: Request) => Promise<Response>;
  function storedChain(chain: unknown) {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      aiProviderChain: chain,
    } as never);
  }
  function written() {
    return vi.mocked(prisma.user.update).mock.calls[0]?.[0].data as
      Record<string, unknown> | undefined;
  }

  it("stores Off on the local entry of a chain that was never customised", async () => {
    storedChain(null);
    const res = await patch(
      patchRequest({ provider: "LOCAL", localReasoningEffort: "none" }),
    );
    expect(res.status).toBe(200);
    const chain = written()?.aiProviderChain as Array<{
      providerType: string;
      reasoningEffort?: string;
    }>;
    expect(chain.find((e) => e.providerType === "local")).toMatchObject({
      enabled: true,
      reasoningEffort: "none",
    });
    expect(chain.filter((e) => e.reasoningEffort)).toHaveLength(1);
  });

  it("holds the gateway's value on a disabled entry when the chain lacks it", async () => {
    storedChain([{ providerType: "local", priority: 1, enabled: true }]);
    await patch(patchRequest({ compatReasoningEffort: "high" }));
    expect(written()?.aiProviderChain).toEqual([
      { providerType: "local", priority: 1, enabled: true },
      {
        providerType: "openai-compatible",
        priority: 2,
        enabled: false,
        reasoningEffort: "high",
      },
    ]);
  });

  it("switches the gateway's entry on when the gateway form saves it as the pick", async () => {
    // The disabled holder above, written for a picked gateway, read as the
    // person switching off the provider they had just picked.
    storedChain(null);
    await patch(
      patchRequest({
        provider: "OPENAI_COMPATIBLE",
        compatReasoningEffort: "low",
      }),
    );
    const chain = written()?.aiProviderChain as Array<{
      providerType: string;
    }>;
    expect(
      chain.find((e) => e.providerType === "openai-compatible"),
    ).toMatchObject({ enabled: true, reasoningEffort: "low" });
  });

  it("does not touch the chain when Default is restated on a default chain", async () => {
    storedChain(null);
    await patch(
      patchRequest({ provider: "LOCAL", localReasoningEffort: null }),
    );
    expect(written()).toEqual({ aiProvider: "LOCAL" });
  });

  it("answers 200 for a body that only restates Default", async () => {
    storedChain(null);
    const res = await patch(patchRequest({ localReasoningEffort: null }));
    expect(res.status).toBe(200);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("refuses a value outside the five", async () => {
    const res = await patch(patchRequest({ localReasoningEffort: "max" }));
    expect(res.status).toBe(422);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});

describe("GET /api/user/ai-provider — reasoning setting (#1126)", () => {
  it("reads both values from the chain, null for Default", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      aiProvider: "LOCAL",
      aiProviderChain: [
        {
          providerType: "local",
          priority: 1,
          enabled: true,
          reasoningEffort: "none",
        },
      ],
    } as never);
    vi.mocked(resolveProviderAvailability).mockResolvedValue({
      aiAvailable: true,
      managedBy: "local",
    });
    const res = await (GET as () => Promise<Response>)();
    const body = (await res.json()) as {
      data: { localReasoningEffort: unknown; compatReasoningEffort: unknown };
    };
    expect(body.data.localReasoningEffort).toBe("none");
    expect(body.data.compatReasoningEffort).toBeNull();
  });
});
