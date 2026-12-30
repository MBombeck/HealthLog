/**
 * v1.21.5 — comprehensive briefing warm-path robustness.
 *
 * Two guarantees, both regressions that left the daily briefing (and the
 * insights trend narrative that reads the same cached block) permanently
 * blank for a large account on a reasoning provider:
 *
 *   1. The generation call carries the wider per-surface upstream timeout
 *      (`AI_BUDGETS.comprehensive.timeoutMs`), so a reasoning-heavy single
 *      turn is no longer aborted at the client's 60 s default mid-stream.
 *   2. A provider failure does NOT silently persist an empty block: no cache
 *      row is written, and the failure is surfaced as a queryable wide-event
 *      annotation rather than swallowed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const findUnique = vi.fn();
const userUpdate = vi.fn();
const resolveProviderChain = vi.fn();
const runRawCompletionWithFallback = vi.fn();
const extractFeatures = vi.fn();
const annotate = vi.fn();

vi.mock("@/lib/ai/coach/history-reach-read", () => ({
  readCoachExclusions: async () => new Set(),
}));
vi.mock("@/lib/db", async () => {
  const { withRowLockDouble } =
    await import("@/lib/cycle/__tests__/row-lock-double");
  return {
    prisma: withRowLockDouble({
      // The briefing path now reserves against the day's token ledger before
      // egress and reconciles after (`reserveBudget` / `reconcileSpend`), both
      // over raw SQL. A zero prior total keeps every generation under the cap,
      // so these suites keep testing what they were written to test.
      $queryRaw: vi.fn(async () => [{ total_tokens: 0, operator_tokens: 0 }]),
      $executeRaw: vi.fn(async () => 0),
      user: {
        findUnique: (...a: unknown[]) => findUnique(...a),
        update: (...a: unknown[]) => userUpdate(...a),
        // v1.32.22 — the cache commit is now a privacy-mode-guarded
        // updateMany; record it on the same spy but return a matched count so the
        // guard proceeds (mode unchanged in these tests).
        updateMany: (...a: unknown[]) => {
          userUpdate(...a);
          return Promise.resolve({ count: 1 });
        },
      },
      auditLog: { deleteMany: vi.fn() },
    }),
  };
});
// The `briefing` capability is available in these fixtures; the refusal
// path has its own test in comprehensive-generate-force.test.ts.
// The wire re-check (`aiEgressRefusal`) passes in these fixtures; its refusal
// arm has its own test in comprehensive-budget-refusal.test.ts.
vi.mock("@/lib/ai/capabilities/egress", () => ({
  aiEgressRefusal: vi.fn(async () => null),
}));
vi.mock("@/lib/ai/capabilities/gate", () => ({
  aiCapabilityForRecord: vi.fn(async () => ({
    available: true,
    reason: null,
    onDeviceAllowed: true,
  })),
  aiCapabilityToServe: async () => ({
    available: true,
    reason: null,
    onDeviceAllowed: true,
  }),
}));
vi.mock("@/lib/ai/provider", () => ({
  resolveProviderChain: (...a: unknown[]) => resolveProviderChain(...a),
}));
vi.mock("@/lib/ai/provider-runner", () => {
  // Defined inside the factory: the mock is hoisted above the module body, so
  // a top-level class reference would hit the temporal dead zone.
  class AllProvidersFailedError extends Error {
    constructor() {
      super("All providers failed");
      this.name = "AllProvidersFailedError";
    }
  }
  return {
    AllProvidersFailedError,
    runRawCompletionWithFallback: (...a: unknown[]) =>
      runRawCompletionWithFallback(...a),
  };
});
vi.mock("@/lib/insights/features", () => ({
  FeaturesPayloadTooLargeError: class extends Error {
    sizeBytes = 0;
  },
  extractFeatures: (...a: unknown[]) => extractFeatures(...a),
  BRIEFING_FEATURE_WINDOW_DAYS: 400,
}));
vi.mock("@/lib/insights/illness-cycle-briefing", () => ({
  buildBriefingIllnessCycleContext: vi.fn().mockResolvedValue(null),
  buildBriefingIllnessCyclePrompt: vi.fn().mockReturnValue(""),
}));
vi.mock("@/lib/insights/glp1-plateau", () => ({
  detectGlp1Plateau: vi.fn(async () => null),
  buildGlp1PlateauPrompt: vi.fn(() => ""),
}));
vi.mock("@/lib/ai/coach/about-me", () => ({
  getSelfContextTextForUser: vi.fn(async () => null),
  buildAboutMeInsightBlock: vi.fn(() => ""),
}));
vi.mock("@/lib/cache/invalidate", () => ({
  invalidateUserInsights: vi.fn(),
}));
vi.mock("@/lib/logging/context", () => ({
  annotate: (...a: unknown[]) => annotate(...a),
}));

import { generateComprehensiveInsight } from "../comprehensive-generate";
import { AllProvidersFailedError } from "@/lib/ai/provider-runner";
import { AI_BUDGETS } from "@/lib/ai/ai-budgets";

// The cached payload is sealed at rest, so its writes need a key.
vi.stubEnv("ENCRYPTION_KEY", "c".repeat(64));

const FEATURES = { weight: { count: 12, latest: 81.4, mean30: 82.1 } };
const VALID = JSON.stringify({ dailyBriefing: { paragraph: "ok" } });

beforeEach(() => {
  vi.clearAllMocks();
  resolveProviderChain.mockResolvedValue([
    { providerType: "codex", instance: {} },
  ]);
  extractFeatures.mockResolvedValue(FEATURES);
  userUpdate.mockResolvedValue({});
  findUnique.mockResolvedValue({
    insightsPrivacyMode: "aggregated",
    insightsCachedAt: null,
    insightsCachedTextEncrypted: null,
    insightsExcludeMetrics: [],
    insightsSnapshotHash: null,
    insightsBriefingRerollDate: null,
  });
});

describe("comprehensive warm-path timeout + failure observability", () => {
  it("threads the wider comprehensive timeout onto the provider call", async () => {
    // The budget must carry an override above the 60 s client default.
    expect(AI_BUDGETS.comprehensive.timeoutMs).toBeGreaterThan(60_000);

    runRawCompletionWithFallback.mockResolvedValue({
      result: { content: VALID, tokensUsed: 10, model: "m" },
      workingProvider: { providerType: "codex" },
      fallbackHops: [],
      tokensSpent: 0,
    });

    const outcome = await generateComprehensiveInsight("u1", { locale: "de" });

    expect(outcome).toEqual({ status: "generated", providerType: "codex" });
    const params = runRawCompletionWithFallback.mock.calls[0][0].params;
    expect(params.timeoutMs).toBe(AI_BUDGETS.comprehensive.timeoutMs);
  });

  it("sends nothing more once the caller's bound has given up (#1279)", async () => {
    // A slow model: its reply (not valid JSON, so the generator would ask
    // again) lands only after the warm's bound fired and aborted the run.
    const controller = new AbortController();
    runRawCompletionWithFallback.mockImplementation(async () => {
      controller.abort();
      return {
        result: { content: "not json", tokensUsed: 10, model: "m" },
        workingProvider: { providerType: "codex" },
        fallbackHops: [],
        tokensSpent: 0,
      };
    });

    await generateComprehensiveInsight("u1", {
      locale: "de",
      signal: controller.signal,
    });

    // The call in flight carried the bound's signal, so the client could tear
    // its request down, and no retry left after the bound.
    expect(runRawCompletionWithFallback).toHaveBeenCalledTimes(1);
    expect(runRawCompletionWithFallback.mock.calls[0][0].params.signal).toBe(
      controller.signal,
    );
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it("does not silently persist an empty block when every provider fails", async () => {
    // The mocked class ignores the argument; `[]` satisfies the real type.
    runRawCompletionWithFallback.mockRejectedValue(
      new AllProvidersFailedError([]),
    );

    const outcome = await generateComprehensiveInsight("u1", { locale: "de" });

    expect(outcome).toEqual({
      status: "failed",
      reason: "all-providers-failed",
    });
    // No cache write — the briefing block is never persisted empty, so the
    // next warm / visit retries instead of serving a permanent blank.
    expect(userUpdate).not.toHaveBeenCalled();
    // The failure is queryable, not swallowed.
    const failAnnotation = annotate.mock.calls.find(
      (c) =>
        (c[0] as { action?: { name?: string } }).action?.name ===
        "insights.generate.comprehensive_failed",
    );
    expect(failAnnotation).toBeDefined();
    expect(
      (failAnnotation![0] as { meta?: { reason?: string } }).meta?.reason,
    ).toBe("all-providers-failed");
  });

  // #1384 — the nightly pass needs to know which configured provider failed,
  // whose credential a refusal was, and whether anything was sent at all.
  it("names the provider that failed first and whether its credential was refused", async () => {
    runRawCompletionWithFallback.mockRejectedValue(
      Object.assign(new AllProvidersFailedError([]), {
        attempts: [
          {
            providerType: "openai-compatible",
            attempt: 1,
            failureReason: "401",
            httpStatus: 401,
          },
        ],
        primaryCredentialExpired: true,
        sentNothing: false,
      }),
    );

    const outcome = await generateComprehensiveInsight("u1", { locale: "de" });

    expect(outcome).toEqual({
      status: "failed",
      reason: "all-providers-failed",
      credentialExpired: true,
      provider: "openai-compatible",
    });
  });

  it("says so when every provider was benched and nothing was sent (#1279)", async () => {
    runRawCompletionWithFallback.mockRejectedValue(
      Object.assign(new AllProvidersFailedError([]), {
        attempts: [
          {
            providerType: "local",
            attempt: 1,
            failureReason: "benched-for-background-work",
            httpStatus: null,
            failureKind: "paused",
          },
        ],
        primaryCredentialExpired: false,
        sentNothing: true,
      }),
    );

    const outcome = await generateComprehensiveInsight("u1", { locale: "de" });

    expect(outcome).toEqual({
      status: "failed",
      reason: "all-providers-failed",
      provider: "local",
      sentNothing: true,
    });
  });
});
