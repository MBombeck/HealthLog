/**
 * v1.4.25 — GLP-1 convenience-route POST tests.
 *
 * Pins the sec-H1 hardening pass: Zod parse, 30/min/user rate-limit,
 * `medication.glp1.update` audit row, bounded `doseValue` / `note` /
 * `effectiveFrom`, XOR refinement between the doseChange / inventory
 * branches. Mirrors the sibling inventory + side-effect fixture
 * pattern so the four routes share one test shape.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    medication: { findUnique: vi.fn() },
    // v1.17.0 — the GET reads the caller's notificationPrefs to resolve
    // the reorder-lead-aware low-stock trigger. Default null = the
    // documented defaults (alert on, 7-day floor, 10-day lead).
    user: {
      findUnique: vi.fn().mockResolvedValue({ notificationPrefs: null }),
    },
    medicationDoseChange: { create: vi.fn(), findMany: vi.fn() },
    medicationInventoryEvent: { create: vi.fn() },
  },
}));

vi.mock("@/lib/medications/route-guards", () => ({
  assertMedicationOwnership: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));

vi.mock("@/lib/auth/audit", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({
    allowed: true,
    limit: 60,
    remaining: 29,
    resetAt: Date.now() + 60_000,
  }),
  rateLimitHeaders: vi.fn(() => ({ "X-RateLimit-Remaining": "0" })),
}));

vi.mock("@/lib/logging/transports", () => ({ emitIfSampled: vi.fn() }));

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => ({ get: () => null })),
  cookies: vi.fn(async () => ({
    get: () => undefined,
    set: () => {},
    delete: () => {},
  })),
}));

import { GET, POST } from "../route";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth/session";
import { auditLog } from "@/lib/auth/audit";
import { checkRateLimit } from "@/lib/rate-limit";
import { assertMedicationOwnership } from "@/lib/medications/route-guards";

const SESSION_OK = {
  session: { id: "sess-1", expiresAt: new Date(Date.now() + 3_600_000) },
  user: { id: "user-1", username: "testuser", role: "USER" as const },
};

const MED_OK = { id: "med-1", userId: "user-1" };

function jsonReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/medications/med-1/glp1", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(checkRateLimit).mockResolvedValue({
    allowed: true,
    limit: 60,
    remaining: 29,
    resetAt: Date.now() + 60_000,
  });
  vi.mocked(assertMedicationOwnership).mockResolvedValue(null);
  vi.mocked(prisma.$transaction).mockImplementation((async (write: unknown) =>
    (write as (tx: unknown) => unknown)(prisma)) as typeof prisma.$transaction);
  vi.mocked(prisma.medicationDoseChange.findMany).mockResolvedValue([]);
});

describe("POST /api/medications/[id]/glp1", () => {
  it("rejects unauthenticated", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    const res = await POST(
      jsonReq({
        doseChange: {
          effectiveFrom: "2026-05-14T08:00:00Z",
          doseValue: 0.5,
          doseUnit: "mg",
        },
      }),
      { params: Promise.resolve({ id: "med-1" }) },
    );
    expect(res.status).toBe(401);
  });

  it("returns 404 when the medication belongs to a different user", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(assertMedicationOwnership).mockResolvedValueOnce(
      new Response(null, { status: 404 }) as never,
    );
    const res = await POST(
      jsonReq({
        doseChange: {
          effectiveFrom: "2026-05-14T08:00:00Z",
          doseValue: 0.5,
          doseUnit: "mg",
        },
      }),
      { params: Promise.resolve({ id: "med-1" }) },
    );
    expect(res.status).toBe(404);
  });

  it("returns 422 when neither doseChange nor inventory is provided", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue(MED_OK as never);
    const res = await POST(jsonReq({}), {
      params: Promise.resolve({ id: "med-1" }),
    });
    expect(res.status).toBe(422);
  });

  it("returns 422 when both doseChange and inventory are provided", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue(MED_OK as never);
    const res = await POST(
      jsonReq({
        doseChange: {
          effectiveFrom: "2026-05-14T08:00:00Z",
          doseValue: 0.5,
          doseUnit: "mg",
        },
        inventory: { delta: 1, reason: "refill" },
      }),
      { params: Promise.resolve({ id: "med-1" }) },
    );
    expect(res.status).toBe(422);
  });

  it("returns 422 when doseValue is negative", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue(MED_OK as never);
    const res = await POST(
      jsonReq({
        doseChange: {
          effectiveFrom: "2026-05-14T08:00:00Z",
          doseValue: -1,
          doseUnit: "mg",
        },
      }),
      { params: Promise.resolve({ id: "med-1" }) },
    );
    expect(res.status).toBe(422);
  });

  it("returns 422 when doseValue is NaN (not a finite number)", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue(MED_OK as never);
    // JSON cannot encode NaN, but Number.NaN reaches the schema if the
    // client base64-encodes or hand-crafts the body. Simulate the
    // post-decode shape by passing `null` (which fails the finite gate)
    // and `1e400` (which JSON renders as null too) via the same path.
    const res = await POST(
      jsonReq({
        doseChange: {
          effectiveFrom: "2026-05-14T08:00:00Z",
          doseValue: null,
          doseUnit: "mg",
        },
      }),
      { params: Promise.resolve({ id: "med-1" }) },
    );
    expect(res.status).toBe(422);
  });

  it("returns 422 when doseValue exceeds 100 mg cap", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue(MED_OK as never);
    const res = await POST(
      jsonReq({
        doseChange: {
          effectiveFrom: "2026-05-14T08:00:00Z",
          doseValue: 250,
          doseUnit: "mg",
        },
      }),
      { params: Promise.resolve({ id: "med-1" }) },
    );
    expect(res.status).toBe(422);
  });

  it("returns 422 when note exceeds 500 chars", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue(MED_OK as never);
    const res = await POST(
      jsonReq({
        doseChange: {
          effectiveFrom: "2026-05-14T08:00:00Z",
          doseValue: 0.5,
          doseUnit: "mg",
          note: "x".repeat(501),
        },
      }),
      { params: Promise.resolve({ id: "med-1" }) },
    );
    expect(res.status).toBe(422);
  });

  it("returns 422 when effectiveFrom predates 2020", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue(MED_OK as never);
    const res = await POST(
      jsonReq({
        doseChange: {
          effectiveFrom: "1995-01-01T00:00:00Z",
          doseValue: 0.5,
          doseUnit: "mg",
        },
      }),
      { params: Promise.resolve({ id: "med-1" }) },
    );
    expect(res.status).toBe(422);
  });

  it("returns 422 when inventory delta is zero", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue(MED_OK as never);
    const res = await POST(
      jsonReq({ inventory: { delta: 0, reason: "noop" } }),
      { params: Promise.resolve({ id: "med-1" }) },
    );
    expect(res.status).toBe(422);
  });

  it("returns 429 when the rate limit is exceeded", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue(MED_OK as never);
    vi.mocked(checkRateLimit).mockResolvedValueOnce({
      allowed: false,
      limit: 60,
      remaining: 0,
      resetAt: Date.now() + 60_000,
    });
    const res = await POST(
      jsonReq({
        doseChange: {
          effectiveFrom: "2026-05-14T08:00:00Z",
          doseValue: 0.5,
          doseUnit: "mg",
        },
      }),
      { params: Promise.resolve({ id: "med-1" }) },
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("X-RateLimit-Remaining")).toBe("0");
  });

  it("creates a doseChange row and writes a medication.glp1.update audit entry", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue(MED_OK as never);
    vi.mocked(prisma.medicationDoseChange.create).mockResolvedValue({
      id: "dc-new",
      effectiveFrom: new Date("2026-05-14T08:00:00Z"),
      doseValue: 0.5,
      doseUnit: "mg",
      note: null,
    } as never);

    const res = await POST(
      jsonReq({
        doseChange: {
          effectiveFrom: "2026-05-14T08:00:00Z",
          doseValue: 0.5,
          doseUnit: "mg",
        },
      }),
      { params: Promise.resolve({ id: "med-1" }) },
    );
    expect(res.status).toBe(201);
    expect(prisma.medicationDoseChange.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        medicationId: "med-1",
        effectiveFrom: new Date("2026-05-14T08:00:00Z"),
        doseValue: 0.5,
        doseUnit: "mg",
        note: null,
      }),
    });
    expect(auditLog).toHaveBeenCalledWith(
      "medication.glp1.update",
      expect.objectContaining({
        userId: "user-1",
        details: expect.objectContaining({
          medicationId: "med-1",
          kind: "doseChange",
          doseChangeId: "dc-new",
          doseValue: 0.5,
          doseUnit: "mg",
        }),
      }),
    );
  });

  it("creates an inventory row and writes a medication.glp1.update audit entry", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue(MED_OK as never);
    vi.mocked(prisma.medicationInventoryEvent.create).mockResolvedValue({
      id: "iv-new",
      delta: 1,
      reason: "refill",
    } as never);

    const res = await POST(
      jsonReq({ inventory: { delta: 1, reason: "refill" } }),
      { params: Promise.resolve({ id: "med-1" }) },
    );
    expect(res.status).toBe(201);
    expect(prisma.medicationInventoryEvent.create).toHaveBeenCalledWith({
      data: { medicationId: "med-1", delta: 1, reason: "refill" },
    });
    expect(auditLog).toHaveBeenCalledWith(
      "medication.glp1.update",
      expect.objectContaining({
        userId: "user-1",
        details: expect.objectContaining({
          medicationId: "med-1",
          kind: "inventory",
          inventoryEventId: "iv-new",
          delta: 1,
          reason: "refill",
        }),
      }),
    );
  });
});

describe("POST /api/medications/[id]/glp1 — 422 multi-issue (v1.4.43 W6)", () => {
  it("surfaces TWO simultaneous validation errors", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue(MED_OK as never);
    const res = await POST(
      jsonReq({
        doseChange: {
          effectiveFrom: "not-iso",
          doseValue: "string",
          doseUnit: "mg",
        },
      }),
      { params: Promise.resolve({ id: "med-1" }) },
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      data: null;
      error: string;
      details: {
        issues: Array<{ path: string; code: string; message: string }>;
      };
    };
    expect(body.data).toBeNull();
    expect(body.error).toBe("Validation failed");
    expect(body.details.issues.length).toBeGreaterThanOrEqual(2);
    for (const issue of body.details.issues) {
      expect(Object.keys(issue).sort()).toEqual(["code", "message", "path"]);
    }
  });

  it("surfaces THREE simultaneous validation errors", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue(MED_OK as never);
    const res = await POST(
      jsonReq({
        doseChange: {
          effectiveFrom: "not-iso",
          doseValue: "string",
          doseUnit: 999,
          note: 123,
        },
      }),
      { params: Promise.resolve({ id: "med-1" }) },
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      details: { issues: Array<unknown> };
    };
    expect(body.details.issues.length).toBeGreaterThanOrEqual(3);
  });
});

describe("GET /api/medications/[id]/glp1 — ownership helper (F-1 C-4)", () => {
  function getReq(): NextRequest {
    return new NextRequest("http://localhost/api/medications/med-1/glp1");
  }

  it("routes ownership through assertMedicationOwnership", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue({
      id: "med-1",
      userId: "user-1",
      doseChanges: [],
      inventoryItems: [],
      inventoryEvents: [],
      intakeEvents: [],
      schedules: [],
      dosesPerUnit: null,
      unitsPerDose: 1,
    } as never);
    const res = await GET(getReq(), {
      params: Promise.resolve({ id: "med-1" }),
    });
    expect(res.status).toBe(200);
    expect(assertMedicationOwnership).toHaveBeenCalledWith("med-1", "user-1");
  });

  it("returns the shared helper's 404 without reading the medication", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(assertMedicationOwnership).mockResolvedValueOnce(
      new Response(null, { status: 404 }) as never,
    );
    const res = await GET(getReq(), {
      params: Promise.resolve({ id: "med-1" }),
    });
    expect(res.status).toBe(404);
    expect(prisma.medication.findUnique).not.toHaveBeenCalled();
  });
});

describe("GET /api/medications/[id]/glp1 — v1.16.10 item-backed inventory", () => {
  function getReq(): NextRequest {
    return new NextRequest("http://localhost/api/medications/med-1/glp1");
  }

  it("sums usable inventory items and derives doses via unitsPerDose", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue({
      id: "med-1",
      userId: "user-1",
      doseChanges: [],
      intakeEvents: [],
      // Weekly cadence — the canonical GLP-1 case. 3 doses ≈ 21 days of
      // runway, comfortably above the reorder-lead-aware trigger
      // (max(7, 10 + 7) = 17), so the flag is FALSE.
      schedules: [
        {
          windowStart: "08:00",
          daysOfWeek: "6",
          timesOfDay: ["08:00"],
          rrule: null,
          rollingIntervalDays: null,
        },
      ],
      reorderLeadDays: null,
      dosesPerUnit: 4,
      unitsPerDose: 2,
      inventoryItems: [
        // Usable: open container with 3 units.
        { state: "IN_USE", unitsTotal: 4, unitsRemaining: 3 },
        // Usable: unopened container with 4 units.
        { state: "ACTIVE", unitsTotal: 4, unitsRemaining: 4 },
        // Not usable: drained.
        { state: "USED_UP", unitsTotal: 4, unitsRemaining: 0 },
        // Not usable: expired stock is not supply.
        { state: "EXPIRED", unitsTotal: 4, unitsRemaining: 4 },
      ],
      // Items exist, so the legacy ledger below must be IGNORED — a
      // stale delta history cannot override the per-item truth.
      inventoryEvents: [{ delta: 9 }],
    } as never);

    const res = await GET(getReq(), {
      params: Promise.resolve({ id: "med-1" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        inventory: {
          pensRemaining: number;
          dosesRemaining: number;
          weeksOfSupply: number;
          lowStock: boolean;
        };
      };
    };
    // 2 usable containers; 7 pooled units / 2 units per dose = 3 doses.
    // v1.17.0 — lowStock now rides the runway model: 3 weekly doses ≈ 21
    // days > trigger 17 ⇒ false.
    expect(body.data.inventory).toEqual({
      pensRemaining: 2,
      dosesRemaining: 3,
      weeksOfSupply: 3,
      lowStock: false,
    });
  });

  it("v1.17.0 — lowStock flag matches the reorder-lead-aware runway decision (fires before the last weekly dose)", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue({
      id: "med-1",
      userId: "user-1",
      doseChanges: [],
      intakeEvents: [],
      // Weekly cadence, ONE dose left ≈ 7 days of runway. With the default
      // 10-day reorder lead the trigger is max(7, 10 + 7) = 17, so runway
      // 7 ≤ 17 ⇒ the card flag lights with reorder headroom — exactly the
      // cron's decision (no longer "at the last dose").
      schedules: [
        {
          windowStart: "08:00",
          daysOfWeek: "6",
          timesOfDay: ["08:00"],
          rrule: null,
          rollingIntervalDays: null,
        },
      ],
      reorderLeadDays: null,
      dosesPerUnit: 1,
      unitsPerDose: 1,
      inventoryItems: [{ state: "ACTIVE", unitsTotal: 4, unitsRemaining: 1 }],
      inventoryEvents: [],
    } as never);

    const res = await GET(getReq(), {
      params: Promise.resolve({ id: "med-1" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { inventory: { dosesRemaining: number; lowStock: boolean } };
    };
    expect(body.data.inventory.dosesRemaining).toBe(1);
    expect(body.data.inventory.lowStock).toBe(true);
  });

  it("v1.17.0 — lowStock is false when the alert is switched off (null threshold)", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      notificationPrefs: { medication: { lowStockRunwayDays: null } },
    } as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue({
      id: "med-1",
      userId: "user-1",
      doseChanges: [],
      intakeEvents: [],
      schedules: [
        {
          windowStart: "08:00",
          daysOfWeek: "6",
          timesOfDay: ["08:00"],
          rrule: null,
          rollingIntervalDays: null,
        },
      ],
      reorderLeadDays: null,
      dosesPerUnit: 1,
      unitsPerDose: 1,
      inventoryItems: [{ state: "ACTIVE", unitsTotal: 4, unitsRemaining: 1 }],
      inventoryEvents: [],
    } as never);

    const res = await GET(getReq(), {
      params: Promise.resolve({ id: "med-1" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { inventory: { lowStock: boolean } };
    };
    expect(body.data.inventory.lowStock).toBe(false);
  });

  it("returns a null inventory block when no items and no ledger rows exist", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue({
      id: "med-1",
      userId: "user-1",
      doseChanges: [],
      intakeEvents: [],
      schedules: [],
      dosesPerUnit: null,
      unitsPerDose: 1,
      inventoryItems: [],
      inventoryEvents: [],
    } as never);

    const res = await GET(getReq(), {
      params: Promise.resolve({ id: "med-1" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { inventory: unknown } };
    expect(body.data.inventory).toBeNull();
  });

  // The legacy delta ledger the POST below still accepts must stay
  // readable: an account that only ever posted `{inventory: {delta}}`
  // sees its pen count on GET instead of a silent null.
  it("falls back to the legacy ledger when the user has zero inventory items", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue({
      id: "med-1",
      userId: "user-1",
      doseChanges: [],
      intakeEvents: [],
      schedules: [],
      dosesPerUnit: 4,
      unitsPerDose: 1,
      inventoryItems: [],
      // Running sum: +2 purchased, −1 used ⇒ 1 pen ⇒ 4 doses.
      inventoryEvents: [{ delta: 2 }, { delta: -1 }],
    } as never);

    const res = await GET(getReq(), {
      params: Promise.resolve({ id: "med-1" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        inventory: {
          pensRemaining: number;
          dosesRemaining: number;
          weeksOfSupply: number;
          lowStock: boolean;
        };
      };
    };
    expect(body.data.inventory).toEqual({
      pensRemaining: 1,
      dosesRemaining: 4,
      weeksOfSupply: 4,
      lowStock: false,
    });
  });

  it("ignores the ledger fallback when dosesPerUnit is not configured", async () => {
    vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
    vi.mocked(prisma.medication.findUnique).mockResolvedValue({
      id: "med-1",
      userId: "user-1",
      doseChanges: [],
      intakeEvents: [],
      schedules: [],
      dosesPerUnit: null,
      unitsPerDose: 1,
      inventoryItems: [],
      inventoryEvents: [{ delta: 2 }],
    } as never);

    const res = await GET(getReq(), {
      params: Promise.resolve({ id: "med-1" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { inventory: unknown } };
    // Pre-item contract: without `dosesPerUnit` the ledger never
    // produced an inventory block either.
    expect(body.data.inventory).toBeNull();
  });
});
