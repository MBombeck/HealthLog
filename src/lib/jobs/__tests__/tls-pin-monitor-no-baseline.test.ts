/**
 * Without `TLS_LEAF_SPKI_PINS` the monitor warns once per process and then
 * only records the served pin: the baseline is optional, and a warning every
 * six hours on a host that never sets it buries the ones that matter.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";

const evt = vi.hoisted(() => ({
  addMeta: vi.fn(),
  addWarning: vi.fn(),
  setAction: vi.fn(),
}));

vi.mock("@/lib/logging/context", () => ({ getEvent: () => evt }));
vi.mock("@/lib/auth/audit", () => ({ auditLog: vi.fn() }));
vi.mock("@/lib/notifications/dispatch-localised", () => ({
  dispatchLocalisedNotification: vi.fn(),
}));
vi.mock("@/lib/tls/leaf-spki", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tls/leaf-spki")>()),
  resolveAppTlsTarget: () => ({ host: "hl.example", port: 443 }),
  fetchLeafSpki: async () => ({
    pin: "served-pin",
    validTo: "2027-01-01T00:00:00.000Z",
    fingerprint256: "AA",
  }),
}));

async function freshMonitor() {
  vi.resetModules();
  return (await import("../tls-pin-monitor")).runTlsPinMonitor;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("TLS_LEAF_SPKI_PINS", "");
});

describe("tls-pin-monitor without a baseline", () => {
  it("warns on the first pass only and records the served pin on every pass", async () => {
    const run = await freshMonitor();
    for (let pass = 0; pass < 3; pass++) {
      await expect(run({} as PrismaClient)).resolves.toMatchObject({
        outcome: "skipped",
        servedPin: "served-pin",
      });
    }
    expect(evt.addWarning).toHaveBeenCalledTimes(1);
    expect(evt.addWarning).toHaveBeenCalledWith(
      expect.stringContaining("TLS_LEAF_SPKI_PINS is not configured"),
    );
    expect(
      evt.addMeta.mock.calls.filter(([key]) => key === "tls_pin_served"),
    ).toHaveLength(3);
  });
});
