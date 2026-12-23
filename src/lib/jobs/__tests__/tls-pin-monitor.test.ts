/**
 * The TLS leaf alarm says a changed pin once per admin, not on every run, and
 * says it again when the first alert reached no channel or when a known pin
 * left the baseline a second time.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ledger = vi.hoisted(() => new Set<string>());
const dispatch = vi.hoisted(() => vi.fn());
const audit = vi.hoisted(() => vi.fn());

vi.mock("@/lib/notifications/dispatch-localised", () => ({
  dispatchLocalisedNotification: dispatch,
}));
vi.mock("@/lib/auth/audit", () => ({ auditLog: audit }));
vi.mock("@/lib/notifications/reminder-dedup", () => ({
  CONFIG_NOTICE_EVENT_TYPE: "ADMIN_CONFIG_NOTICE",
  claimNotificationEvent: async (
    _db: unknown,
    claim: { recordUserId: string; dedupKey: string },
  ) => {
    const key = `${claim.recordUserId}|${claim.dedupKey}`;
    if (ledger.has(key)) return false;
    ledger.add(key);
    return true;
  },
  releaseNotificationEvent: async (
    _db: unknown,
    claim: { recordUserId?: string; dedupKey: string },
  ) => {
    for (const key of ledger) {
      const [user, dedupKey] = key.split("|");
      if (dedupKey !== claim.dedupKey) continue;
      if (claim.recordUserId && claim.recordUserId !== user) continue;
      ledger.delete(key);
    }
  },
}));
vi.mock("@/lib/tls/leaf-spki", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tls/leaf-spki")>()),
  resolveAppTlsTarget: () => ({ host: "health.example", port: 443 }),
  fetchLeafSpki: async () => ({
    pin: "served-pin",
    validTo: "2027-01-01",
    fingerprint256: "aa",
  }),
}));

import type { PrismaClient } from "@/generated/prisma/client";
import { runTlsPinMonitor } from "@/lib/jobs/tls-pin-monitor";

const prisma = {
  user: { findMany: async () => [{ id: "a" }, { id: "b" }] },
} as unknown as PrismaClient;

const outcome = (dispatched: boolean) => ({
  dispatched,
  channelsAttempted: 1,
  channelsSucceeded: dispatched ? 1 : 0,
});

beforeEach(() => {
  ledger.clear();
  audit.mockReset();
  dispatch.mockReset().mockResolvedValue(outcome(true));
  vi.stubEnv("TLS_LEAF_SPKI_PINS", "old-pin");
});

describe("the changed-pin alarm", () => {
  it("goes to each admin once and is audited once while the pin stays unknown", async () => {
    await runTlsPinMonitor(prisma);
    expect((await runTlsPinMonitor(prisma)).outcome).toBe("changed");
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it("is told again to the admin whose channels all failed", async () => {
    dispatch.mockResolvedValueOnce(outcome(false));
    await runTlsPinMonitor(prisma);
    await runTlsPinMonitor(prisma);
    expect(dispatch.mock.calls.map(([call]) => call.userId)).toEqual([
      "a",
      "b",
      "a",
    ]);
  });

  it("starts over once the pin was known in between", async () => {
    await runTlsPinMonitor(prisma);
    vi.stubEnv("TLS_LEAF_SPKI_PINS", "old-pin,served-pin");
    expect((await runTlsPinMonitor(prisma)).outcome).toBe("ok");
    vi.stubEnv("TLS_LEAF_SPKI_PINS", "old-pin");
    await runTlsPinMonitor(prisma);
    expect(dispatch).toHaveBeenCalledTimes(4);
  });
});
