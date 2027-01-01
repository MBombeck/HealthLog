import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import type { Biomarker, BiomarkerUnit } from "@/generated/prisma/client";

vi.mock("@/lib/db", () => {
  const prisma = {
    biomarker: {
      findFirst: vi.fn(),
      findMany: vi.fn(async () => []),
      update: vi.fn(),
      delete: vi.fn(),
    },
    // v1.43 — the marker's other spellings, read and replaced with it.
    biomarkerAlias: {
      findMany: vi.fn(async () => []),
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
    // The marker's further units, read and replaced with it.
    biomarkerUnit: {
      findMany: vi.fn(async () => []),
      deleteMany: vi.fn(),
      upsert: vi.fn(),
    },
    biomarkerMerge: { findFirst: vi.fn(async () => null) },
    labResult: {
      deleteMany: vi.fn(),
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 0),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    labResultImportKey: { createMany: vi.fn() },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
    // The edit holds the marker's row first (`lockMarker`).
    $queryRaw: vi.fn(async () => []),
  };
  // `$transaction` is set in `beforeEach`: the callback form for the delete
  // and the edit, the batch form where a caller still uses it.
  return { prisma: { ...prisma, $transaction: vi.fn() } };
});

vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));

vi.mock("@/lib/auth/audit", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/logging/transports", () => ({ emitIfSampled: vi.fn() }));

vi.mock("@/lib/labs/biomarker-store", () => ({
  encryptContextToBytes: vi.fn(() => new Uint8Array([1])),
  decryptContextFromBytes: vi.fn(() => "ctx"),
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => ({ get: () => null })),
  cookies: vi.fn(async () => ({
    get: () => undefined,
    set: () => {},
    delete: () => {},
  })),
}));

import { GET, PUT, DELETE } from "../route";
import { getSession } from "@/lib/auth/session";
import { auditLog } from "@/lib/auth/audit";
import { prisma } from "@/lib/db";

const SESSION_OK = {
  session: { id: "sess-1", expiresAt: new Date(Date.now() + 3_600_000) },
  user: { id: "user-1", username: "u", role: "USER" as const, locale: "en" },
};

const EXISTING = {
  id: "bm-1",
  userId: "user-1",
  name: "LDL",
  unit: "mg/dL",
  lowerBound: 0,
  upperBound: 100,
  panel: null,
  hidden: false,
  contextEncrypted: null,
  unitChangedAt: null,
  createdAt: new Date("2026-06-01T00:00:00.000Z"),
  updatedAt: new Date("2026-06-01T00:00:00.000Z"),
};

/** The caller's session, the one cast the route's session type needs. */
function signIn() {
  vi.mocked(getSession).mockResolvedValue(SESSION_OK as never);
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });

function putReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/biomarkers/bm-1", {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

function delReq(): NextRequest {
  return new NextRequest("http://localhost/api/biomarkers/bm-1", {
    method: "DELETE",
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(prisma.auditLog.create).mockResolvedValue({} as never);
  // v1.37.0 — the 422 breadcrumb goes through `auditLog()` and the route
  // chains `.catch()` on it; `resetAllMocks` clears the factory's resolution.
  vi.mocked(auditLog).mockResolvedValue(undefined);
  vi.mocked(prisma.$transaction).mockImplementation((async (arg: unknown) =>
    typeof arg === "function"
      ? (arg as (tx: unknown) => Promise<unknown>)(prisma)
      : Promise.all(arg as Promise<unknown>[])) as never);
  vi.mocked(prisma.biomarkerAlias.findMany).mockResolvedValue([]);
  vi.mocked(prisma.biomarker.findMany).mockResolvedValue([]);
  vi.mocked(prisma.biomarkerUnit.findMany).mockResolvedValue([]);
  vi.mocked(prisma.biomarkerMerge.findFirst).mockResolvedValue(null);
  // The locked row still has the unit the route read before it.
  vi.mocked(prisma.$queryRaw).mockResolvedValue([
    { id: EXISTING.id, unit: EXISTING.unit },
  ]);
  vi.mocked(prisma.labResult.updateMany).mockResolvedValue({ count: 0 });
});

describe("GET /api/biomarkers/[id] — trend (v1.44)", () => {
  const YEAR_MS = 365.25 * 86_400_000;
  const getReq = () =>
    new NextRequest("http://localhost/api/biomarkers/bm-1", { method: "GET" });

  it("carries the marker's slope over every stored reading", async () => {
    signIn();
    vi.mocked(prisma.biomarker.findFirst).mockResolvedValue(EXISTING as never);
    const t0 = Date.now() - 2 * YEAR_MS;
    vi.mocked(prisma.labResult.findMany).mockResolvedValue([
      { takenAt: new Date(t0), value: 60, unit: "mg/dL" },
      { takenAt: new Date(t0 + YEAR_MS), value: 70, unit: "mg/dL" },
      // An older reading whose unit does not convert stays off the line.
      { takenAt: new Date(t0 + 1.5 * YEAR_MS), value: 7, unit: "IU/L" },
      { takenAt: new Date(t0 + 2 * YEAR_MS), value: 80, unit: "mg/dL" },
    ] as never);
    const res = await GET(getReq(), params("bm-1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.name).toBe("LDL");
    expect(body.data.trend).toMatchObject({
      status: "ok",
      n: 3,
      slopePerYear: 10,
      projection: "exits",
      exitBound: "high",
    });
    expect(prisma.labResult.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: "user-1",
          biomarkerId: "bm-1",
          deletedAt: null,
        }),
      }),
    );
  });

  it("answers insufficient below three readings", async () => {
    signIn();
    vi.mocked(prisma.biomarker.findFirst).mockResolvedValue(EXISTING as never);
    vi.mocked(prisma.labResult.findMany).mockResolvedValue([]);
    const body = await (await GET(getReq(), params("bm-1"))).json();
    expect(body.data.trend).toEqual({
      status: "insufficient",
      reason: "too_few_values",
      n: 0,
      spanDays: 0,
    });
  });
});

describe("DELETE /api/biomarkers/[id]", () => {
  it("drops the marker and its readings in one userId-narrowed transaction", async () => {
    signIn();
    vi.mocked(prisma.biomarker.findFirst).mockResolvedValue(EXISTING as never);
    vi.mocked(prisma.labResult.deleteMany).mockResolvedValue({ count: 3 });
    vi.mocked(prisma.labResultImportKey.createMany).mockResolvedValue({
      count: 0,
    });
    vi.mocked(prisma.biomarker.delete).mockResolvedValue(EXISTING as never);

    const res = await DELETE(delReq(), params("bm-1"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { deleted: boolean } | null };
    expect(body.data?.deleted).toBe(true);

    expect(prisma.labResult.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", biomarkerId: "bm-1" },
    });
    expect(prisma.biomarker.delete).toHaveBeenCalledWith({
      where: { id: "bm-1" },
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("404s a cross-user marker without deleting anything", async () => {
    signIn();
    vi.mocked(prisma.biomarker.findFirst).mockResolvedValue({
      ...EXISTING,
      userId: "other-user",
    } as never);

    const res = await DELETE(delReq(), params("bm-1"));
    expect(res.status).toBe(404);
    expect(prisma.labResult.deleteMany).not.toHaveBeenCalled();
    expect(prisma.biomarker.delete).not.toHaveBeenCalled();
  });
});

describe("PUT /api/biomarkers/[id] — target range", () => {
  it("persists an updated reference window", async () => {
    signIn();
    vi.mocked(prisma.biomarker.findFirst).mockResolvedValue(EXISTING as never);
    vi.mocked(prisma.biomarker.update).mockResolvedValue({
      ...EXISTING,
      lowerBound: 10,
      upperBound: 50,
    } as never);

    const res = await PUT(
      putReq({ lowerBound: 10, upperBound: 50 }),
      params("bm-1"),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { lowerBound: number; upperBound: number } | null;
    };
    expect(body.data?.lowerBound).toBe(10);
    expect(body.data?.upperBound).toBe(50);

    const updateCall = vi.mocked(prisma.biomarker.update).mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(updateCall.data.lowerBound).toBe(10);
    expect(updateCall.data.upperBound).toBe(50);
  });

  it("422s an inverted target range without updating", async () => {
    signIn();
    vi.mocked(prisma.biomarker.findFirst).mockResolvedValue(EXISTING as never);

    const res = await PUT(
      putReq({ lowerBound: 80, upperBound: 20 }),
      params("bm-1"),
    );
    expect(res.status).toBe(422);
    expect(prisma.biomarker.update).not.toHaveBeenCalled();
  });
});

describe("PUT /api/biomarkers/[id] — a no-unit marker given a unit", () => {
  // A marker minted from a text result holds a range that came with no
  // unit ("10 - 20" beside "SEE NOTE"). Under a real unit those numbers are
  // not a window, so they give way to the bounds the edit sends, or to none,
  // the way the first numeric import reading treats them.
  const TEXT_MARKER: Biomarker = {
    ...EXISTING,
    unit: "",
    lowerBound: 10,
    upperBound: 20,
    analyteKey: null,
  };

  function setUp() {
    signIn();
    vi.mocked(prisma.biomarker.findFirst).mockResolvedValue(TEXT_MARKER);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([
      { id: TEXT_MARKER.id, unit: TEXT_MARKER.unit },
    ]);
    vi.mocked(prisma.biomarker.update).mockResolvedValue(TEXT_MARKER);
  }
  const updateData = () =>
    (
      vi.mocked(prisma.biomarker.update).mock.calls[0][0] as {
        data: Record<string, unknown>;
      }
    ).data;

  it("drops the unitless bounds the edit does not set", async () => {
    setUp();
    const res = await PUT(putReq({ unit: "mg/dL" }), params("bm-1"));
    expect(res.status).toBe(200);
    expect(updateData()).toMatchObject({
      unit: "mg/dL",
      lowerBound: null,
      upperBound: null,
    });
  });

  it("writes the numbers the marker holds under the unit it was given", async () => {
    setUp();
    vi.mocked(prisma.biomarker.update).mockResolvedValue({
      ...TEXT_MARKER,
      unit: "mg/dL",
    });
    const res = await PUT(
      putReq({ unit: "mg/dL", confirmUnitStamp: true }),
      params("bm-1"),
    );
    expect(res.status).toBe(200);
    // Confirmed, so nothing is counted: a marker without a unit is not locked
    // by its numbers, and the question was already asked.
    expect(prisma.labResult.count).not.toHaveBeenCalled();
    expect(prisma.labResult.updateMany).toHaveBeenCalledWith({
      where: {
        userId: TEXT_MARKER.userId,
        biomarkerId: "bm-1",
        value: { not: null },
        unit: { in: ["", "1"] },
      },
      data: { unit: "mg/dL" },
    });
  });

  it("asks first while numbers would take the unit, and writes nothing", async () => {
    setUp();
    vi.mocked(prisma.labResult.count).mockResolvedValue(3);
    const res = await PUT(putReq({ unit: "mg/dL" }), params("bm-1"));
    expect(res.status).toBe(409);
    expect((await res.json()).meta).toMatchObject({
      errorCode: "biomarkers.unit.confirmStamp",
      readingCount: 3,
    });
    expect(prisma.labResult.count).toHaveBeenCalledWith({
      where: {
        userId: TEXT_MARKER.userId,
        biomarkerId: "bm-1",
        value: { not: null },
        deletedAt: null,
        unit: { in: ["", "1"] },
      },
    });
    expect(prisma.biomarker.update).not.toHaveBeenCalled();
    expect(prisma.labResult.updateMany).not.toHaveBeenCalled();
  });

  it("asks nothing when no number would take the unit", async () => {
    setUp();
    vi.mocked(prisma.biomarker.update).mockResolvedValue({
      ...TEXT_MARKER,
      unit: "mg/dL",
    });
    const res = await PUT(putReq({ unit: "mg/dL" }), params("bm-1"));
    expect(res.status).toBe(200);
  });

  it("restamps nothing on an edit that leaves the unit alone", async () => {
    setUp();
    const res = await PUT(putReq({ panel: "Urine" }), params("bm-1"));
    expect(res.status).toBe(200);
    expect(prisma.labResult.updateMany).not.toHaveBeenCalled();
  });

  it("keeps the bounds the edit sends with the unit", async () => {
    setUp();
    await PUT(putReq({ unit: "mg/dL", upperBound: 150 }), params("bm-1"));
    expect(updateData()).toMatchObject({ lowerBound: null, upperBound: 150 });
  });

  it("keeps them under the unity, the unit they were printed in", async () => {
    setUp();
    await PUT(putReq({ unit: "1" }), params("bm-1"));
    expect(updateData()).not.toHaveProperty("lowerBound");
    expect(updateData()).not.toHaveProperty("upperBound");
  });
});

describe("PUT /api/biomarkers/[id] — further units (#1785)", () => {
  const MARKER: Biomarker = { ...EXISTING, analyteKey: null };
  const UNIT_ROW: BiomarkerUnit = {
    id: "bu-1",
    userId: "user-1",
    biomarkerId: "bm-1",
    unit: "mmol/L",
    unitNormalised: "mmol/L",
    factor: 38.67,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
  };

  beforeEach(() => {
    signIn();
    vi.mocked(prisma.biomarker.findFirst).mockResolvedValue(MARKER);
    vi.mocked(prisma.biomarker.update).mockResolvedValue(MARKER);
  });

  it("stores the set and answers with it", async () => {
    vi.mocked(prisma.biomarkerUnit.findMany)
      .mockResolvedValueOnce([])
      .mockResolvedValue([UNIT_ROW]);
    const res = await PUT(
      putReq({ units: [{ unit: " mmol/L ", factor: 38.67 }] }),
      params("bm-1"),
    );
    expect(res.status).toBe(200);
    expect(prisma.biomarkerUnit.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          userId: "user-1",
          biomarkerId: "bm-1",
          unit: "mmol/L",
          factor: 38.67,
        }),
      }),
    );
    expect(prisma.biomarkerUnit.deleteMany).toHaveBeenCalledWith({
      where: {
        userId: "user-1",
        biomarkerId: "bm-1",
        unitNormalised: { notIn: ["mmol/L"] },
      },
    });
    const body = await res.json();
    expect(body.data.units).toEqual([{ unit: "mmol/L", factor: 38.67 }]);
  });

  it("refuses the marker's own unit, naming it", async () => {
    const res = await PUT(
      putReq({ units: [{ unit: "mg/dl", factor: 1 }] }),
      params("bm-1"),
    );
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.meta).toMatchObject({
      errorCode: "biomarkers.units.same_as_marker_unit",
      unit: "mg/dl",
    });
    expect(prisma.biomarkerUnit.upsert).not.toHaveBeenCalled();
  });

  it("refuses a factor that is not above zero", async () => {
    const res = await PUT(
      putReq({ units: [{ unit: "mmol/L", factor: 0 }] }),
      params("bm-1"),
    );
    expect(res.status).toBe(422);
    expect(prisma.biomarkerUnit.upsert).not.toHaveBeenCalled();
  });

  it("drops the units when the marker's unit changes to one nothing converts into", async () => {
    vi.mocked(prisma.biomarker.update).mockResolvedValue({
      ...MARKER,
      unit: "drops",
    });
    const res = await PUT(putReq({ unit: "drops" }), params("bm-1"));
    expect(res.status).toBe(200);
    expect(prisma.biomarkerUnit.deleteMany).toHaveBeenCalledWith({
      where: {
        userId: "user-1",
        biomarkerId: "bm-1",
        unitNormalised: { notIn: [] },
      },
    });
  });

  it("leaves the units alone on an edit that does not name them", async () => {
    const res = await PUT(putReq({ lowerBound: 10 }), params("bm-1"));
    expect(res.status).toBe(200);
    expect(prisma.biomarkerUnit.deleteMany).not.toHaveBeenCalled();
    expect(prisma.biomarkerUnit.upsert).not.toHaveBeenCalled();
  });
});
