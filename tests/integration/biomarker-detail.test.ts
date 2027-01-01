/**
 * Integration suite for the biomarker resource route
 * (`/api/biomarkers/{id}`) against a real Postgres.
 *
 * Covers the two detail-page mutations:
 *   - PUT adjusts the target range (and rejects an inverted window), and
 *     refuses a unit change while readings are linked, because readers
 *     label every reading with the marker's unit,
 *   - DELETE drops the marker together with its readings in one
 *     userId-narrowed transaction, leaving another user's marker untouched.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cookieJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

const USER_ID = "user-biomarker-detail-test";
const OTHER_USER_ID = "user-biomarker-other-test";

vi.mock("next/headers", async () => {
  const { cookieJar, headerJar } = await import("./mock-next-headers");
  return {
    headers: vi.fn(async () => ({
      get: (name: string) => headerJar.get(name.toLowerCase()) ?? null,
    })),
    cookies: vi.fn(async () => ({
      get: (name: string) => {
        const value = cookieJar.get(name);
        return value ? { name, value } : undefined;
      },
      set: (name: string, value: string) => {
        cookieJar.set(name, value);
      },
      delete: (name: string) => {
        cookieJar.delete(name);
      },
    })),
  };
});

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  const prisma = getPrismaClient();
  await prisma.user.createMany({
    data: [
      { id: USER_ID, username: "bm-detail", email: "bm-detail@example.test" },
      {
        id: OTHER_USER_ID,
        username: "bm-other",
        email: "bm-other@example.test",
      },
    ],
  });
  const session = await prisma.session.create({
    data: { userId: USER_ID, expiresAt: new Date(Date.now() + 60 * 60 * 1000) },
  });
  cookieJar.set("healthlog_session", session.id);
});

const params = (id: string) => ({ params: Promise.resolve({ id }) });

function putReq(id: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/biomarkers/${id}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function delReq(id: string): NextRequest {
  return new NextRequest(`http://localhost/api/biomarkers/${id}`, {
    method: "DELETE",
  });
}

async function seedMarkerWithReadings(userId: string, name: string) {
  const prisma = getPrismaClient();
  const marker = await prisma.biomarker.create({
    data: { userId, name, unit: "mg/dL", lowerBound: 0, upperBound: 100 },
  });
  await prisma.labResult.createMany({
    data: [
      {
        userId,
        biomarkerId: marker.id,
        analyte: name,
        unit: "mg/dL",
        value: 95,
        takenAt: new Date("2026-06-20T08:00:00.000Z"),
      },
      {
        userId,
        biomarkerId: marker.id,
        analyte: name,
        unit: "mg/dL",
        value: 88,
        takenAt: new Date("2026-05-20T08:00:00.000Z"),
      },
    ],
  });
  return marker;
}

describe("PUT /api/biomarkers/{id} — target range (real Postgres)", () => {
  it("persists an updated reference window", async () => {
    const { PUT } = await import("@/app/api/biomarkers/[id]/route");
    const marker = await seedMarkerWithReadings(USER_ID, "LDL");

    const res = await PUT(
      putReq(marker.id, { lowerBound: 10, upperBound: 50 }),
      params(marker.id),
    );
    expect(res.status).toBe(200);

    const row = await getPrismaClient().biomarker.findUnique({
      where: { id: marker.id },
    });
    expect(row?.lowerBound).toBe(10);
    expect(row?.upperBound).toBe(50);
  });

  it("422s an inverted target range and leaves the bounds untouched", async () => {
    const { PUT } = await import("@/app/api/biomarkers/[id]/route");
    const marker = await seedMarkerWithReadings(USER_ID, "HbA1c");

    const res = await PUT(
      putReq(marker.id, { lowerBound: 80, upperBound: 20 }),
      params(marker.id),
    );
    expect(res.status).toBe(422);

    const row = await getPrismaClient().biomarker.findUnique({
      where: { id: marker.id },
    });
    expect(row?.lowerBound).toBe(0);
    expect(row?.upperBound).toBe(100);
  });
});

describe("PUT /api/biomarkers/{id} — unit lock (real Postgres)", () => {
  it("refuses a unit change while readings are linked and changes nothing", async () => {
    const { PUT } = await import("@/app/api/biomarkers/[id]/route");
    const marker = await seedMarkerWithReadings(USER_ID, "Glucose");

    const res = await PUT(
      putReq(marker.id, { unit: "mmol/L", upperBound: 120 }),
      params(marker.id),
    );

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.data).toBeNull();
    expect(body.meta).toMatchObject({
      errorCode: "biomarkers.unit.locked",
      readingCount: 2,
    });
    const row = await getPrismaClient().biomarker.findUniqueOrThrow({
      where: { id: marker.id },
    });
    // Nothing of the request landed, not even the bound beside the unit.
    expect(row.unit).toBe("mg/dL");
    expect(row.upperBound).toBe(100);
  });

  it("frees the unit once every reading is deleted, and keeps those deleted nothing converts (#1116)", async () => {
    const { PUT } = await import("@/app/api/biomarkers/[id]/route");
    const { POST: RESTORE } = await import("@/app/api/labs/restore/route");
    const prisma = getPrismaClient();
    const marker = await seedMarkerWithReadings(USER_ID, "Ferritin");
    await prisma.labResult.updateMany({
      where: { biomarkerId: marker.id },
      data: { deletedAt: new Date() },
    });

    const res = await PUT(
      putReq(marker.id, { unit: "IU/L" }),
      params(marker.id),
    );
    expect(res.status).toBe(200);

    // The undo would show the old numbers under the new unit unconverted.
    const ids = (
      await prisma.labResult.findMany({
        where: { biomarkerId: marker.id },
        select: { id: true },
      })
    ).map((r) => r.id);
    const undo = await RESTORE(
      new NextRequest("http://localhost/api/labs/restore", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids }),
      }),
    );
    expect(undo.status).toBe(200);
    expect((await undo.json()).data.restored).toBe(0);
    expect(
      await prisma.labResult.count({
        where: { biomarkerId: marker.id, deletedAt: null },
      }),
    ).toBe(0);
  });

  it("accepts the unchanged unit beside another edit", async () => {
    const { PUT } = await import("@/app/api/biomarkers/[id]/route");
    const marker = await seedMarkerWithReadings(USER_ID, "HbA1c");

    const res = await PUT(
      putReq(marker.id, { unit: "mg/dL", upperBound: 90 }),
      params(marker.id),
    );

    expect(res.status).toBe(200);
    const row = await getPrismaClient().biomarker.findUniqueOrThrow({
      where: { id: marker.id },
    });
    expect(row.upperBound).toBe(90);
  });

  it("allows a unit change on a marker with no readings", async () => {
    const { PUT } = await import("@/app/api/biomarkers/[id]/route");
    const marker = await getPrismaClient().biomarker.create({
      data: { userId: USER_ID, name: "TSH", unit: "mU/L" },
    });

    const res = await PUT(
      putReq(marker.id, { unit: "µIU/mL" }),
      params(marker.id),
    );

    expect(res.status).toBe(200);
    const row = await getPrismaClient().biomarker.findUniqueOrThrow({
      where: { id: marker.id },
    });
    expect(row.unit).toBe("µIU/mL");
  });
});

/**
 * #1393 — a marker minted from a text result ("negative", "SEE NOTE") has an
 * empty unit: none has been chosen yet, and the first numeric reading gives
 * it one. The lock guards numbers stored in a unit, so it never fires on such
 * a marker, and a rename or a spelling of the same unit never trips it.
 */
async function seedTextMarker(name: string) {
  const prisma = getPrismaClient();
  const marker = await prisma.biomarker.create({
    data: { userId: USER_ID, name, unit: "" },
  });
  await prisma.labResult.create({
    data: {
      userId: USER_ID,
      biomarkerId: marker.id,
      analyte: name,
      unit: "",
      valueText: "negative",
      takenAt: new Date("2026-06-20T08:00:00.000Z"),
    },
  });
  return marker;
}

describe("PUT /api/biomarkers/{id} — a marker without a unit (#1393)", () => {
  it("renames a marker minted from a text result and keeps its empty unit", async () => {
    const { PUT } = await import("@/app/api/biomarkers/[id]/route");
    const marker = await seedTextMarker("Urine protein");

    const res = await PUT(
      putReq(marker.id, { name: "Protein (urine)" }),
      params(marker.id),
    );

    expect(res.status).toBe(200);
    const row = await getPrismaClient().biomarker.findUniqueOrThrow({
      where: { id: marker.id },
    });
    expect(row.name).toBe("Protein (urine)");
    expect(row.unit).toBe("");
  });

  it("lets a text-only marker take the unity, since no number is stored in its unit", async () => {
    const { PUT } = await import("@/app/api/biomarkers/[id]/route");
    const marker = await seedTextMarker("Nitrite");

    const res = await PUT(
      putReq(marker.id, { name: "Nitrite (urine)", unit: "1" }),
      params(marker.id),
    );

    expect(res.status).toBe(200);
    const row = await getPrismaClient().biomarker.findUniqueOrThrow({
      where: { id: marker.id },
    });
    expect(row.name).toBe("Nitrite (urine)");
    expect(row.unit).toBe("1");
  });

  it("lets a text-only marker take a real unit", async () => {
    const { PUT } = await import("@/app/api/biomarkers/[id]/route");
    const marker = await seedTextMarker("Glucose (urine)");

    const res = await PUT(
      putReq(marker.id, { unit: "mg/dL" }),
      params(marker.id),
    );

    expect(res.status).toBe(200);
    const row = await getPrismaClient().biomarker.findUniqueOrThrow({
      where: { id: marker.id },
    });
    expect(row.unit).toBe("mg/dL");
  });

  it("accepts another spelling of the stored unit while numbers are linked", async () => {
    const { PUT } = await import("@/app/api/biomarkers/[id]/route");
    const marker = await seedMarkerWithReadings(USER_ID, "Cholesterol");

    const res = await PUT(
      putReq(marker.id, { name: "Total cholesterol", unit: "mg/dl" }),
      params(marker.id),
    );

    expect(res.status).toBe(200);
    const row = await getPrismaClient().biomarker.findUniqueOrThrow({
      where: { id: marker.id },
    });
    expect(row.name).toBe("Total cholesterol");
  });

  it("still locks a real change and counts only the numeric readings", async () => {
    const { PUT } = await import("@/app/api/biomarkers/[id]/route");
    const prisma = getPrismaClient();
    const marker = await seedMarkerWithReadings(USER_ID, "Albumin");
    await prisma.labResult.create({
      data: {
        userId: USER_ID,
        biomarkerId: marker.id,
        analyte: "Albumin",
        unit: "",
        valueText: "SEE NOTE",
        takenAt: new Date("2026-04-20T08:00:00.000Z"),
      },
    });

    const res = await PUT(putReq(marker.id, { unit: "1" }), params(marker.id));

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.meta).toMatchObject({
      errorCode: "biomarkers.unit.locked",
      readingCount: 2,
    });
    const row = await prisma.biomarker.findUniqueOrThrow({
      where: { id: marker.id },
    });
    expect(row.unit).toBe("mg/dL");
  });
});

/**
 * #1785 — older reports printed a count bare, so its marker was set up with
 * no unit; newer ones print the unit. The numbers the marker holds state no
 * unit, so naming one converts nothing: they take it with the marker.
 */
async function seedUnitlessMarkerWithNumbers(name: string, unit: "" | "1") {
  const prisma = getPrismaClient();
  const marker = await prisma.biomarker.create({
    data: { userId: USER_ID, name, unit, lowerBound: 0, upperBound: 1 },
  });
  const reading = (value: number, day: string, deletedAt: Date | null) => ({
    userId: USER_ID,
    biomarkerId: marker.id,
    analyte: name,
    unit,
    value,
    takenAt: new Date(`2026-${day}T08:00:00.000Z`),
    deletedAt,
  });
  await prisma.labResult.createMany({
    data: [
      reading(0.21, "06-20", null),
      reading(0.18, "05-20", null),
      reading(0.3, "04-20", new Date("2026-04-21T08:00:00.000Z")),
      {
        userId: USER_ID,
        biomarkerId: marker.id,
        analyte: name,
        unit: "",
        valueText: "SEE NOTE",
        takenAt: new Date("2026-03-20T08:00:00.000Z"),
      },
    ],
  });
  return marker;
}

describe("PUT /api/biomarkers/{id} — naming the unit of a marker that had none (#1785)", () => {
  it.each(["1", ""] as const)(
    "gives a marker kept in %j and its numbers a real unit, values unchanged",
    async (stored) => {
      const { PUT } = await import("@/app/api/biomarkers/[id]/route");
      const prisma = getPrismaClient();
      const marker = await seedUnitlessMarkerWithNumbers(
        `Eosinophils ${stored || "empty"}`,
        stored,
      );

      const res = await PUT(
        putReq(marker.id, { unit: "10^3/µL", confirmUnitStamp: true }),
        params(marker.id),
      );

      expect(res.status).toBe(200);
      const row = await prisma.biomarker.findUniqueOrThrow({
        where: { id: marker.id },
      });
      expect(row.unit).toBe("10^3/µL");
      // The window came with no unit and the edit sent none.
      expect(row.lowerBound).toBeNull();
      expect(row.upperBound).toBeNull();
      const readings = await prisma.labResult.findMany({
        where: { biomarkerId: marker.id },
        orderBy: { takenAt: "desc" },
        select: { value: true, valueText: true, unit: true, sourceUnit: true },
      });
      expect(readings).toEqual([
        { value: 0.21, valueText: null, unit: "10^3/µL", sourceUnit: null },
        { value: 0.18, valueText: null, unit: "10^3/µL", sourceUnit: null },
        // A deleted number too, so an undo returns it under the marker's unit.
        { value: 0.3, valueText: null, unit: "10^3/µL", sourceUnit: null },
        // A text result states no unit and keeps none.
        { value: null, valueText: "SEE NOTE", unit: "", sourceUnit: null },
      ]);
    },
  );

  it("asks before the numbers take the unit, counting the live ones", async () => {
    const { PUT } = await import("@/app/api/biomarkers/[id]/route");
    const prisma = getPrismaClient();
    const marker = await seedUnitlessMarkerWithNumbers("Neutrophils", "1");

    const res = await PUT(
      putReq(marker.id, { unit: "10^3/µL" }),
      params(marker.id),
    );

    expect(res.status).toBe(409);
    expect((await res.json()).meta).toMatchObject({
      errorCode: "biomarkers.unit.confirmStamp",
      readingCount: 2,
    });
    const row = await prisma.biomarker.findUniqueOrThrow({
      where: { id: marker.id },
    });
    expect(row.unit).toBe("1");
    const units = await prisma.labResult.findMany({
      where: { biomarkerId: marker.id, value: { not: null } },
      select: { unit: true },
    });
    expect(units.map((r) => r.unit)).toEqual(["1", "1", "1"]);
  });

  it("locks the unit again once it is a real one", async () => {
    const { PUT } = await import("@/app/api/biomarkers/[id]/route");
    const marker = await seedUnitlessMarkerWithNumbers("Basophils", "1");
    expect(
      (
        await PUT(
          putReq(marker.id, { unit: "10^3/µL", confirmUnitStamp: true }),
          params(marker.id),
        )
      ).status,
    ).toBe(200);

    const res = await PUT(
      putReq(marker.id, { unit: "10^9/L" }),
      params(marker.id),
    );

    expect(res.status).toBe(422);
    expect((await res.json()).meta).toMatchObject({
      errorCode: "biomarkers.unit.locked",
      readingCount: 2,
    });
  });

  it("never touches a reading that states a real unit, nor another marker's", async () => {
    const { PUT } = await import("@/app/api/biomarkers/[id]/route");
    const prisma = getPrismaClient();
    const marker = await seedUnitlessMarkerWithNumbers("Monocytes", "1");
    const other = await seedUnitlessMarkerWithNumbers("Lymphocytes", "1");
    // Deleted while the marker was in another unit, before it lost it.
    const stale = await prisma.labResult.create({
      data: {
        userId: USER_ID,
        biomarkerId: marker.id,
        analyte: "Monocytes",
        unit: "%",
        value: 7,
        takenAt: new Date("2026-02-20T08:00:00.000Z"),
        deletedAt: new Date("2026-02-21T08:00:00.000Z"),
      },
    });

    const res = await PUT(
      putReq(marker.id, { unit: "10^3/µL", confirmUnitStamp: true }),
      params(marker.id),
    );

    expect(res.status).toBe(200);
    expect(
      (await prisma.labResult.findUniqueOrThrow({ where: { id: stale.id } }))
        .unit,
    ).toBe("%");
    const untouched = await prisma.labResult.findMany({
      where: { biomarkerId: other.id, value: { not: null } },
      select: { unit: true },
    });
    expect(untouched.map((r) => r.unit)).toEqual(["1", "1", "1"]);
  });
});

describe("DELETE /api/biomarkers/{id} (real Postgres)", () => {
  it("drops the marker together with its readings", async () => {
    const { DELETE } = await import("@/app/api/biomarkers/[id]/route");
    const marker = await seedMarkerWithReadings(USER_ID, "Ferritin");

    const res = await DELETE(delReq(marker.id), params(marker.id));
    expect(res.status).toBe(200);

    const prisma = getPrismaClient();
    expect(await prisma.biomarker.count({ where: { id: marker.id } })).toBe(0);
    expect(
      await prisma.labResult.count({ where: { biomarkerId: marker.id } }),
    ).toBe(0);
  });

  it("404s another user's marker and leaves it (and its readings) intact", async () => {
    const { DELETE } = await import("@/app/api/biomarkers/[id]/route");
    const foreign = await seedMarkerWithReadings(OTHER_USER_ID, "TSH");

    const res = await DELETE(delReq(foreign.id), params(foreign.id));
    expect(res.status).toBe(404);

    const prisma = getPrismaClient();
    expect(await prisma.biomarker.count({ where: { id: foreign.id } })).toBe(1);
    expect(
      await prisma.labResult.count({ where: { biomarkerId: foreign.id } }),
    ).toBe(2);
  });
});
