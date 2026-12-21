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
 * Mutation check: drop `bindAnswerRequired` from the `bind` in
 * `resolveProviderChain` and every case goes red; drop one client's
 * `isAnswerless` and the predicate case does not notice, the chain case does.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const BLANK = " \n\n ";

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
