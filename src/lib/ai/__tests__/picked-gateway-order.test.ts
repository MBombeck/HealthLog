/**
 * The picked gateway's place in the main chain, read by resolution, the
 * presence probe and the chain summary alike: ahead of the operator's key,
 * whatever state the chain is in, unless the chain switched it off.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: vi.fn(), update: vi.fn() },
    appSettings: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/crypto", () => ({
  decrypt: vi.fn((v: string) => `decrypted:${v}`),
  encrypt: vi.fn((v: string) => `encrypted:${v}`),
}));
vi.mock("@/lib/ai/codex-oauth", () => ({
  refreshDeviceTokens: vi.fn(),
  encryptCodexCreds: vi.fn(),
  decryptCodexCreds: vi.fn(),
}));

import { prisma } from "@/lib/db";
import { probeProviderChain, resolveProviderChain } from "../provider";
import {
  chainWithReasoningEffort,
  mainChainServing,
  PROVIDER_CHAIN_DEFAULT,
} from "../provider-chain";

const OWNER = {
  origin: "owner" as const,
  recordUserId: "u1",
  actorUserId: "u1",
  grantId: null,
};

const ROW = {
  aiProvider: "OPENAI_COMPATIBLE",
  aiModel: null,
  aiLocalBaseUrl: null,
  aiLocalModel: null,
  aiAnthropicKeyEncrypted: null,
  aiLocalKeyEncrypted: null,
  aiOpenaiKeyEncrypted: null,
  aiCompatBaseUrl: "https://gateway.example/v1",
  aiCompatKeyEncrypted: null,
  aiCompatModel: "llama-3",
  role: "USER",
  aiNamedChains: null,
  useCentralCodex: false,
  managedProfileAt: null,
  aiResponseTimeoutSeconds: null,
  labsLocalOcrEnabled: false,
  codexConnectionStatus: null,
  codexAccessTokenEncrypted: null,
  codexRefreshTokenEncrypted: null,
};

const DEFAULT_SAVED = PROVIDER_CHAIN_DEFAULT.map((entry) => ({ ...entry }));

function serve(aiProviderChain: unknown, adminKey: string | null) {
  const read = async (args: { select?: Record<string, unknown> }) =>
    args.select?.codexAccessTokenEncrypted && !args.select?.aiProvider
      ? {
          codexAccessTokenEncrypted: null,
          codexRefreshTokenEncrypted: null,
          codexTokenExpiresAt: null,
          codexConnectionStatus: "disconnected",
        }
      : { ...ROW, aiProviderChain };
  vi.mocked(prisma.user.findUnique).mockImplementation(
    read as unknown as typeof prisma.user.findUnique,
  );
  const settings = {
    adminAiKeyEncrypted: adminKey,
    adminAiModel: "gpt-4o-mini",
    adminAiBaseUrl: "https://api.openai.com/v1",
    adminCodexConnectionStatus: null,
  };
  vi.mocked(prisma.appSettings.findUnique).mockImplementation(
    (async () => settings) as unknown as typeof prisma.appSettings.findUnique,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
});

const SERVING_CHAINS: Array<[string, unknown]> = [
  ["never saved", null],
  ["saved with the default content", DEFAULT_SAVED],
  ["saved before the editor listed the gateway", [...DEFAULT_SAVED].reverse()],
  [
    "holding the switched-off reasoning entry",
    chainWithReasoningEffort(null, "openai-compatible", "low"),
  ],
  [
    "holding the entry the gateway form switches on",
    chainWithReasoningEffort(null, "openai-compatible", "low", true),
  ],
  [
    "holding the entry the gateway form switched on over a held one",
    chainWithReasoningEffort(
      chainWithReasoningEffort(null, "openai-compatible", "low"),
      "openai-compatible",
      "high",
      true,
    ),
  ],
];

describe.each([
  ["with the operator's key", "enc-admin"],
  ["without the operator's key", null],
])("the picked gateway %s", (_label, adminKey) => {
  const expected = adminKey
    ? ["openai-compatible", "admin-openai"]
    : ["openai-compatible"];

  it.each(SERVING_CHAINS)(
    "leads resolution, presence and the summary on a chain %s",
    async (_case, chain) => {
      serve(chain, adminKey);
      expect(
        (await resolveProviderChain("u1", null)).map((c) => c.providerType),
      ).toEqual(expected);
      expect(
        (await probeProviderChain("u1", OWNER)).entries.map(
          (e) => e.providerType,
        ),
      ).toEqual(expected);
      const summary = mainChainServing({
        aiProvider: ROW.aiProvider,
        aiProviderChain: chain,
      })
        .filter((e) => e.enabled)
        .map((e) => e.providerType);
      expect(summary.indexOf("openai-compatible")).toBeGreaterThanOrEqual(0);
      expect(summary.indexOf("openai-compatible")).toBeLessThan(
        summary.indexOf("admin-openai"),
      );
    },
  );

  it("stays off once the person switched it off in the chain", async () => {
    const chain = [
      ...DEFAULT_SAVED,
      { providerType: "openai-compatible", priority: 6, enabled: false },
    ];
    serve(chain, adminKey);
    const off = adminKey ? ["admin-openai"] : [];
    expect(
      (await resolveProviderChain("u1", null)).map((c) => c.providerType),
    ).toEqual(off);
    expect(
      (await probeProviderChain("u1", OWNER)).entries.map(
        (e) => e.providerType,
      ),
    ).toEqual(off);
    expect(
      mainChainServing({ aiProvider: ROW.aiProvider, aiProviderChain: chain })
        .filter((e) => e.enabled)
        .map((e) => e.providerType),
    ).not.toContain("openai-compatible");
  });

  it("keeps the place a person gave it in the chain editor", async () => {
    const chain = [
      { providerType: "admin-openai", priority: 1, enabled: true },
      { providerType: "openai-compatible", priority: 2, enabled: true },
    ];
    serve(chain, adminKey);
    expect(
      (await resolveProviderChain("u1", null)).map((c) => c.providerType),
    ).toEqual(adminKey ? ["admin-openai", "openai-compatible"] : expected);
  });
});

describe("a gateway that is not picked", () => {
  it("is not added to the chain", () => {
    expect(
      mainChainServing({ aiProvider: "OPENAI", aiProviderChain: null }).map(
        (e) => e.providerType,
      ),
    ).toEqual(PROVIDER_CHAIN_DEFAULT.map((e) => e.providerType));
  });
});
