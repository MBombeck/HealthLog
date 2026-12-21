/**
 * #2159 — no provider hands a call site a reply without an answer.
 *
 * Every entry type in `PROVIDER_CHAIN_TYPES` is resolved through
 * `resolveProviderChain` with a client that answers with whitespace alone,
 * whatever the client's own check would make of it, and each entry must
 * refuse it as `empty_response`. The clients are stubbed on purpose: the
 * point is that the rule holds where the instance is handed out, for a client
 * that lets the blank reply through. The clients' own predicate is covered
 * below, and `ai-provider-resolution-guard.test.ts` holds every binding site.
 *
 * The streamed path is held the same way, and so is its request budget: a
 * client's own repeat inside a streamed call (`askUnreasoned` in the Local
 * client) runs through both binders on the instance and must arrive with the
 * call's own `RequestHops`, spend from it, and be logged as part of that one
 * call (`aroundCompletionCalls`).
 *
 * Mutation check: drop `bindAnswerRequired` from the `bind` in
 * `resolveProviderChain` and every case goes red; drop one client's
 * `isAnswerless` and the predicate case does not notice, the chain case does;
 * call `around` for a repeat in `aroundCompletionCalls` and the budget case
 * does.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const BLANK = " \n\n ";

/** What the fake stream does, and the budgets its requests arrived with. */
const streamed = vi.hoisted(() => ({
  mode: "blank" as "blank" | "repeat",
  budgets: [] as unknown[],
}));

vi.mock("@/lib/safe-fetch", () => ({
  safeFetch: vi.fn(async () => new Response("{}")),
}));
vi.mock("@/lib/logging/signal", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/logging/signal")>()),
  emitOutcome: vi.fn(),
}));

function fakeClient(defaultType: string) {
  return class {
    readonly type: string;
    responseTimeoutSeconds: number | null = null;
    reasoningEffort: string | null = null;
    constructor(config: { providerType?: string } = {}) {
      this.type = config.providerType ?? defaultType;
    }
    async generateCompletion() {
      return {
        content: BLANK,
        tokensUsed: 7,
        model: "m",
        providerType: this.type,
      };
    }
    /** Streams like the Local client: a repeat hands its budget on. */
    async generateCompletionStream(
      params: unknown,
      onDelta: (delta: string) => void,
      hops?: InstanceType<typeof import("../request-hops").RequestHops>,
    ): Promise<unknown> {
      const { RequestHops } = await import("../request-hops");
      const budget = hops ?? new RequestHops();
      if (streamed.mode === "blank") {
        return { content: BLANK, tokensUsed: 7, model: "m" };
      }
      await budget.fetch("https://llm.example.org/v1/chat/completions");
      streamed.budgets.push(budget);
      if (budget.canSend && streamed.budgets.length < 5) {
        return (
          this as unknown as {
            generateCompletionStream: (...a: unknown[]) => Promise<unknown>;
          }
        ).generateCompletionStream(params, onDelta, budget);
      }
      onDelta("answer");
      return { content: "answer", tokensUsed: 9, model: "m" };
    }
  };
}

vi.mock("../openai-client", () => ({ OpenAIClient: fakeClient("admin-key") }));
vi.mock("../anthropic-client", () => ({
  AnthropicClient: fakeClient("anthropic"),
}));
vi.mock("../local-client", () => ({
  LocalOpenAICompatibleClient: fakeClient("local"),
}));
vi.mock("../codex-client", () => ({ CodexClient: fakeClient("codex") }));
vi.mock("../codex-oauth", async (importActual) => {
  const actual = await importActual<typeof import("../codex-oauth")>();
  const creds = {
    accessToken: "a",
    refreshToken: "r",
    accountId: "acct",
    expiresAt: new Date(Date.now() + 86_400_000),
  };
  return {
    ...actual,
    decryptCodexCreds: vi.fn(() => creds),
    decryptAdminCodexCreds: vi.fn(() => creds),
  };
});
vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: vi.fn(), update: vi.fn() },
    appSettings: { findUnique: vi.fn(), update: vi.fn() },
  },
}));
vi.mock("@/lib/crypto", () => ({
  decrypt: vi.fn((v: string) => `decrypted:${v}`),
  encrypt: vi.fn((v: string) => `encrypted:${v}`),
}));

import { prisma } from "@/lib/db";
import { emitOutcome } from "@/lib/logging/signal";
import { MAX_REQUESTS_PER_CALL } from "../request-hops";
import { isAnswerless } from "../answer-required";
import { PROVIDER_CHAIN_TYPES } from "../provider-chain";
import { resolveProviderChain, resolveProviderForTest } from "../provider";

type UserRow = NonNullable<Awaited<ReturnType<typeof prisma.user.findUnique>>>;
type SettingsRow = NonNullable<
  Awaited<ReturnType<typeof prisma.appSettings.findUnique>>
>;

const EVERY_ENTRY = {
  aiProvider: "LOCAL",
  aiModel: "shared",
  aiLocalBaseUrl: "https://llm.example.org/v1",
  aiLocalModel: "local-model",
  aiAnthropicKeyEncrypted: "anthropic-key",
  aiLocalKeyEncrypted: null,
  aiOpenaiKeyEncrypted: "openai-key",
  aiCompatBaseUrl: "https://gateway.example.org/v1",
  aiCompatKeyEncrypted: null,
  aiCompatModel: "gateway-model",
  role: "USER",
  aiProviderChain: PROVIDER_CHAIN_TYPES.filter((t) => t !== "admin-codex").map(
    (providerType, i) => ({ providerType, priority: i + 1, enabled: true }),
  ),
  aiNamedChains: null,
  useCentralCodex: true,
  managedProfileAt: null,
  aiResponseTimeoutSeconds: null,
  codexConnectionStatus: "connected",
  codexAccessTokenEncrypted: "codex-access",
  codexRefreshTokenEncrypted: "codex-refresh",
} as unknown as UserRow;

const OPERATOR = {
  id: "singleton",
  adminAiKeyEncrypted: "operator-key",
  adminAiBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
  adminAiModel: "gemini-2.5-flash",
  adminCodexConnectionStatus: "connected",
  adminCodexAccessTokenEncrypted: "central-access",
  adminCodexRefreshTokenEncrypted: "central-refresh",
  adminCodexAccountIdEncrypted: "central-account",
  adminCodexTokenExpiresAt: new Date(Date.now() + 86_400_000),
} as unknown as SettingsRow;

beforeEach(() => {
  streamed.mode = "blank";
  streamed.budgets.length = 0;
  vi.mocked(emitOutcome).mockClear();
  vi.mocked(prisma.user.findUnique).mockResolvedValue(EVERY_ENTRY);
  vi.mocked(prisma.appSettings.findUnique).mockResolvedValue(OPERATOR);
});

describe("an answerless reply is refused on every chain entry", () => {
  it("covers every type in PROVIDER_CHAIN_TYPES", async () => {
    const chain = await resolveProviderChain("user-1", null);
    expect(chain.map((e) => e.providerType).sort()).toEqual(
      [...PROVIDER_CHAIN_TYPES].sort(),
    );
    for (const entry of chain) {
      await expect(
        entry.instance.generateCompletion({
          system: "s",
          messages: [{ role: "user", content: "hi" }],
        }),
        entry.providerType,
      ).rejects.toMatchObject({
        httpStatus: 0,
        kind: "empty_response",
        tokensUsed: 7,
      });
    }
  });

  it("covers the connection test's provider too", async () => {
    const provider = await resolveProviderForTest("user-1", {
      provider: "ANTHROPIC",
    });
    await expect(
      provider.generateCompletion({
        system: "s",
        messages: [{ role: "user", content: "hi" }],
      }),
    ).rejects.toMatchObject({ kind: "empty_response" });
  });
});

describe("a streamed call", () => {
  const coachTurn = {
    system: "s",
    messages: [{ role: "user" as const, content: "hi" }],
  };

  it("refuses an answerless streamed reply on every entry", async () => {
    const chain = await resolveProviderChain("user-1", null);
    for (const entry of chain) {
      await expect(
        entry.instance.generateCompletionStream!(coachTurn, () => {}),
        entry.providerType,
      ).rejects.toMatchObject({ kind: "empty_response" });
    }
  });

  it("spends one budget and is logged once, its repeat included", async () => {
    streamed.mode = "repeat";
    const [entry] = await resolveProviderChain("user-1", null);
    const result = await entry.instance.generateCompletionStream!(
      coachTurn,
      () => {},
    );
    expect(result.content).toBe("answer");
    expect(streamed.budgets).toHaveLength(MAX_REQUESTS_PER_CALL);
    expect(new Set(streamed.budgets).size).toBe(1);
    const served = vi
      .mocked(emitOutcome)
      .mock.calls.filter(([e]) => e.action === "ai.chain.served");
    expect(served).toHaveLength(1);
  });
});

describe("isAnswerless", () => {
  it("reads blank text without a tool call as no answer", () => {
    expect(isAnswerless("")).toBe(true);
    expect(isAnswerless(null)).toBe(true);
    expect(isAnswerless(BLANK)).toBe(true);
    expect(isAnswerless(BLANK, [])).toBe(true);
    expect(isAnswerless(" ok ")).toBe(false);
    expect(isAnswerless("", [{ id: "1" }])).toBe(false);
  });
});
