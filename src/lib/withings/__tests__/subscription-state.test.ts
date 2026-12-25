import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as IntegrationStatusModule from "@/lib/integrations/status";
import type * as MeasurementRollupsModule from "@/lib/rollups/measurement-rollups";

const eventMock = vi.hoisted(() => ({
  addMeta: vi.fn(),
  addWarning: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    measurement: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    withingsConnection: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/crypto", () => ({
  decrypt: vi.fn((value: string) => value),
  encrypt: vi.fn((value: string) => value),
}));

vi.mock("../client", () => ({
  fetchMeasurements: vi.fn(),
  subscribeWebhook: vi.fn(),
  unsubscribeWebhook: vi.fn(),
}));
vi.mock("../oauth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../oauth")>();
  return {
    ...actual,
    withingsOAuth: { ...actual.withingsOAuth, refresh: vi.fn() },
  };
});

vi.mock("../credentials", () => ({
  getUserWithingsCredentials: vi.fn(async () => ({
    clientId: "client-id",
    clientSecret: "client-secret",
  })),
}));

vi.mock("@/lib/integrations/status", async () => {
  const actual = await vi.importActual<typeof IntegrationStatusModule>(
    "@/lib/integrations/status",
  );
  return {
    ...actual,
    isReauthRequired: vi.fn().mockResolvedValue(false),
    recordSyncFailure: vi.fn().mockResolvedValue(undefined),
    recordSyncSuccess: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock("@/lib/rollups/measurement-rollups", async () => {
  const actual = await vi.importActual<typeof MeasurementRollupsModule>(
    "@/lib/rollups/measurement-rollups",
  );
  return {
    ...actual,
    recomputeBucketsForMeasurement: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/cache/invalidate", () => ({
  invalidateUserDashboardSnapshot: vi.fn(),
  invalidateUserMeasurements: vi.fn(),
}));

vi.mock("@/lib/logging/context", () => ({
  getEvent: vi.fn(() => eventMock),
  annotate: vi.fn(),
}));

import { prisma } from "@/lib/db";
import { subscribeWebhook, unsubscribeWebhook } from "../client";
import { WithingsApiError } from "../response-classifier";
import {
  WITHINGS_NOTIFY_APPLIS,
  WITHINGS_SUBSCRIPTION_BASE_RETRY_MS,
  markWithingsLegacySubscription,
  parseWithingsWebhookSubscriptionState,
  retryDueWithingsWebhookSubscriptions,
  setupWebhook,
} from "../webhook-subscription";

const NOW = new Date("2026-07-21T10:00:00.000Z");

function connection(subscriptionState: unknown = null) {
  return {
    id: "connection-1",
    userId: "user-1",
    withingsUserId: "withings-user-1",
    accessToken: "encrypted-access-token",
    refreshToken: "encrypted-refresh-token",
    tokenExpiresAt: new Date("2099-07-21T12:00:00.000Z"),
    webhookSubscriptionState: subscriptionState,
    updatedAt: ROW_VERSION,
  };
}

const ROW_VERSION = new Date("2099-07-20T12:00:00.000Z");

function persistedState(via: "update" | "updateMany" = "update") {
  const calls = vi.mocked(prisma.withingsConnection[via]).mock.calls;
  const data = calls.at(-1)?.[0].data as {
    webhookSubscriptionState: unknown;
    webhookSubscriptionRetryAt: Date | null;
  };
  return data;
}

function stateWithTransientCategory(nextRetryAt: string) {
  return {
    version: 1,
    outcomes: Object.fromEntries(
      WITHINGS_NOTIFY_APPLIS.map((appli) => [
        String(appli),
        appli === 2
          ? {
              status: "transient",
              attemptCount: 1,
              lastAttemptAt: NOW.toISOString(),
              nextRetryAt,
              withingsStatus: 2554,
            }
          : {
              status: "success",
              attemptCount: 1,
              lastAttemptAt: NOW.toISOString(),
              nextRetryAt: null,
              withingsStatus: null,
            },
      ]),
    ),
  };
}

/** The one connection as the database would answer it, in this state. */
function storeState(state?: unknown) {
  vi.mocked(prisma.withingsConnection.findUnique).mockResolvedValue(
    connection(state) as never,
  );
}

/** The accounts whose stored retry time has passed. */
function listDue(...userIds: string[]) {
  vi.mocked(prisma.withingsConnection.findMany).mockResolvedValue(
    userIds.map((userId) => ({ userId })) as never,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.$transaction).mockImplementation(async (run) =>
    run(prisma as never),
  );
  storeState();
  listDue();
  vi.mocked(prisma.withingsConnection.update).mockResolvedValue({} as never);
  vi.mocked(subscribeWebhook).mockResolvedValue(undefined);
});

describe("Withings webhook subscription durability", () => {
  it("persists every category outcome when one subscription fails transiently", async () => {
    vi.mocked(subscribeWebhook).mockImplementation(
      async (_token, _url, appli) => {
        if (appli === 2) {
          throw new WithingsApiError({
            verb: "subscribe",
            classification: "transient",
            withingsStatus: 2554,
            reason: "withings_2554",
            upstreamError: "credential=must-not-be-logged",
          });
        }
      },
    );

    await setupWebhook("user-1", NOW);

    expect(subscribeWebhook).toHaveBeenCalledTimes(
      WITHINGS_NOTIFY_APPLIS.length,
    );
    expect(prisma.withingsConnection.update).toHaveBeenCalledTimes(
      WITHINGS_NOTIFY_APPLIS.length,
    );

    const persisted = persistedState();
    const state = parseWithingsWebhookSubscriptionState(
      persisted.webhookSubscriptionState,
      NOW,
    );
    expect(state.outcomes["1"].status).toBe("success");
    expect(state.outcomes["2"]).toMatchObject({
      status: "transient",
      attemptCount: 1,
      withingsStatus: 2554,
    });
    expect(state.outcomes["4"].status).toBe("success");
    expect(state.outcomes["16"].status).toBe("success");
    expect(state.outcomes["44"].status).toBe("success");
    expect(persisted.webhookSubscriptionRetryAt?.toISOString()).toBe(
      new Date(
        NOW.getTime() + WITHINGS_SUBSCRIPTION_BASE_RETRY_MS,
      ).toISOString(),
    );
    expect(eventMock.addWarning).not.toHaveBeenCalledWith(
      expect.stringContaining("must-not-be-logged"),
    );
  });

  it.each([
    { classification: "persistent" as const, withingsStatus: 293 },
    { classification: "reauth_required" as const, withingsStatus: 401 },
  ])(
    "persists $classification failures without scheduling a hot-loop retry",
    async ({ classification, withingsStatus }) => {
      vi.mocked(subscribeWebhook).mockImplementation(
        async (_token, _url, appli) => {
          if (appli === 2) {
            throw new WithingsApiError({
              verb: "subscribe",
              classification,
              withingsStatus,
              reason: `withings_${withingsStatus}`,
            });
          }
        },
      );

      await setupWebhook("user-1", NOW);

      const persisted = persistedState();
      const state = parseWithingsWebhookSubscriptionState(
        persisted.webhookSubscriptionState,
        NOW,
      );
      expect(state.outcomes["2"]).toMatchObject({
        status: classification,
        withingsStatus,
      });
      expect(persisted.webhookSubscriptionRetryAt).toBeNull();
    },
  );

  it("validates untrusted JSON and replaces an invalid versioned payload with pending outcomes", () => {
    const parsed = parseWithingsWebhookSubscriptionState(
      {
        version: 1,
        outcomes: {
          "1": {
            status: "success",
            attemptCount: -4,
            lastAttemptAt: "not-a-date",
          },
        },
      },
      NOW,
    );

    for (const appli of WITHINGS_NOTIFY_APPLIS) {
      expect(parsed.outcomes[`${appli}`].status).toBe("pending");
    }
  });

  it("the hourly retry selects only due connections and retries only their due transient category", async () => {
    const dueAt = new Date(NOW.getTime() - 1).toISOString();
    listDue("user-1");
    storeState(stateWithTransientCategory(dueAt));

    await retryDueWithingsWebhookSubscriptions(NOW);

    expect(prisma.withingsConnection.findMany).toHaveBeenCalledWith({
      where: { webhookSubscriptionRetryAt: { lte: NOW } },
      select: { userId: true },
    });
    expect(subscribeWebhook).toHaveBeenCalledTimes(1);
    expect(subscribeWebhook).toHaveBeenCalledWith(
      "encrypted-access-token",
      expect.any(String),
      2,
    );

    const state = parseWithingsWebhookSubscriptionState(
      persistedState().webhookSubscriptionState,
      NOW,
    );
    expect(state.outcomes["1"].attemptCount).toBe(1);
    expect(state.outcomes["1"].status).toBe("success");
    expect(state.outcomes["2"].attemptCount).toBe(2);
    expect(state.outcomes["2"].status).toBe("success");
    expect(persistedState().webhookSubscriptionRetryAt).toBeNull();
  });

  it("does not retry successful or not-yet-due categories", async () => {
    const futureRetryAt = new Date(NOW.getTime() + 60_000).toISOString();
    listDue("user-1");
    storeState(stateWithTransientCategory(futureRetryAt));

    await retryDueWithingsWebhookSubscriptions(NOW);

    expect(subscribeWebhook).not.toHaveBeenCalled();
    expect(prisma.withingsConnection.update).not.toHaveBeenCalled();
  });

  describe("a subscription still on the query-form callback", () => {
    const PATH_URL = "https://hl.example/api/withings/webhook/s3cret";
    const QUERY_URL = "https://hl.example/api/withings/webhook?secret=s3cret";

    beforeEach(() => {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://hl.example");
      vi.stubEnv("WITHINGS_WEBHOOK_SECRET", "s3cret");
    });
    afterEach(() => vi.unstubAllEnvs());

    const LAST_ATTEMPT = new Date("2026-07-01T10:00:00.000Z").toISOString();

    function settled() {
      return {
        ...stateWithTransientCategory(NOW.toISOString()).outcomes["1"],
        lastAttemptAt: LAST_ATTEMPT,
      };
    }

    it("is queued by its delivery and moved by the hourly repair", async () => {
      const allSuccess = {
        version: 1,
        outcomes: Object.fromEntries(
          WITHINGS_NOTIFY_APPLIS.map((appli) => [String(appli), settled()]),
        ),
      };
      storeState(allSuccess);

      await markWithingsLegacySubscription("user-1", 1, NOW);

      expect(
        vi.mocked(prisma.withingsConnection.updateMany).mock.calls[0][0].where,
      ).toEqual({ id: "connection-1", updatedAt: ROW_VERSION });
      const marked = persistedState("updateMany");
      expect(marked.webhookSubscriptionRetryAt?.toISOString()).toBe(
        NOW.toISOString(),
      );
      listDue("user-1");
      storeState(marked.webhookSubscriptionState);

      await retryDueWithingsWebhookSubscriptions(NOW);

      expect(vi.mocked(subscribeWebhook).mock.calls).toEqual([
        ["encrypted-access-token", PATH_URL, 1],
      ]);
      expect(vi.mocked(unsubscribeWebhook).mock.calls).toEqual([
        ["encrypted-access-token", QUERY_URL, 1],
      ]);
      const state = parseWithingsWebhookSubscriptionState(
        persistedState().webhookSubscriptionState,
        NOW,
      );
      expect(state.outcomes["1"].status).toBe("success");
      expect(persistedState().webhookSubscriptionRetryAt).toBeNull();
    });

    it("leaves a category that needs a reconnect, and an unknown one, alone", async () => {
      const reauth = {
        version: 1,
        outcomes: Object.fromEntries(
          WITHINGS_NOTIFY_APPLIS.map((appli) => [
            String(appli),
            { ...settled(), status: "reauth_required" },
          ]),
        ),
      };
      storeState(reauth);

      await markWithingsLegacySubscription("user-1", 1, NOW);
      await markWithingsLegacySubscription("user-1", 99, NOW);

      expect(prisma.withingsConnection.updateMany).not.toHaveBeenCalled();
    });

    it("a fresh subscription revokes nothing", async () => {
      await setupWebhook("user-1", NOW);
      expect(subscribeWebhook).toHaveBeenCalledWith(
        "encrypted-access-token",
        PATH_URL,
        1,
      );
      expect(unsubscribeWebhook).not.toHaveBeenCalled();
    });

    it("keeps the path subscription when the revoke fails", async () => {
      const legacy = {
        version: 1,
        outcomes: Object.fromEntries(
          WITHINGS_NOTIFY_APPLIS.map((appli) => [
            String(appli),
            appli === 1
              ? {
                  ...settled(),
                  status: "legacy",
                  nextRetryAt: NOW.toISOString(),
                }
              : settled(),
          ]),
        ),
      };
      listDue("user-1");
      storeState(legacy);
      vi.mocked(unsubscribeWebhook).mockRejectedValueOnce(
        new WithingsApiError({
          verb: "revoke",
          classification: "persistent",
          withingsStatus: 293,
          reason: "withings_293",
        }),
      );

      await retryDueWithingsWebhookSubscriptions(NOW);

      const state = parseWithingsWebhookSubscriptionState(
        persistedState().webhookSubscriptionState,
        NOW,
      );
      expect(state.outcomes["1"].status).toBe("success");
      expect(persistedState().webhookSubscriptionRetryAt).toBeNull();
    });

    it("moves later each time while the revoke keeps failing", async () => {
      vi.mocked(unsubscribeWebhook).mockRejectedValue(new Error("not found"));
      storeState({
        version: 1,
        outcomes: Object.fromEntries(
          WITHINGS_NOTIFY_APPLIS.map((appli) => [String(appli), settled()]),
        ),
      });

      const waits: number[] = [];
      let now = NOW;
      for (let round = 0; round < 12; round += 1) {
        await markWithingsLegacySubscription("user-1", 1, now);
        const marked = persistedState("updateMany");
        const due = marked.webhookSubscriptionRetryAt as Date;
        waits.push(due.getTime() - now.getTime());
        listDue("user-1");
        storeState(marked.webhookSubscriptionState);
        now = due;
        await retryDueWithingsWebhookSubscriptions(now);
        storeState(persistedState().webhookSubscriptionState);
      }

      const minutes = waits.map((ms) => ms / 60_000);
      expect(minutes.slice(0, 4)).toEqual([0, 10, 20, 40]);
      expect(minutes.at(-1)).toBe(24 * 60);
      expect(subscribeWebhook).toHaveBeenCalledTimes(12);
    });
  });
});
