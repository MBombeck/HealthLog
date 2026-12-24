/**
 * A marker's further units, each with the factor the person set (#1785),
 * against a real Postgres: the set is stored through the marker's PUT, a
 * reading in one of the units is written converted with what the report
 * printed kept beside it, readings already stored follow a factor that is
 * added or corrected, and a merge carries the units of a source kept in the target's unit.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { cookieJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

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
      set: (name: string, value: string) => cookieJar.set(name, value),
      delete: (name: string) => cookieJar.delete(name),
    })),
  };
});

const USER_ID = "user-biomarker-units";

beforeEach(async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  cookieJar.clear();
  await prisma.user.create({
    data: { id: USER_ID, username: "bm-units", email: "bm-units@example.test" },
  });
  const session = await prisma.session.create({
    data: { userId: USER_ID, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
});

function json(body: unknown, url: string, method = "POST") {
  return new NextRequest(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });

async function seedCount() {
  const prisma = getPrismaClient();
  const marker = await prisma.biomarker.create({
    data: {
      userId: USER_ID,
      name: "Erythrocytes",
      unit: "10^3/µL",
      lowerBound: 4300,
      upperBound: 5900,
    },
  });
  // Stored before the unit was added; it keeps its value and unit.
  await prisma.labResult.create({
    data: {
      userId: USER_ID,
      biomarkerId: marker.id,
      analyte: "Erythrocytes",
      value: 4800,
      unit: "10^3/µL",
      takenAt: new Date("2026-10-01T08:00:00.000Z"),
    },
  });
  return marker;
}

async function addReading(biomarkerId: string, value: number, unit: string) {
  const { POST } = await import("@/app/api/labs/route");
  return POST(
    json(
      {
        biomarkerId,
        value,
        unit,
        sourceReferenceLow: 4.3,
        sourceReferenceHigh: 5.9,
        takenAt: "2026-12-01T08:00:00.000Z",
      },
      "http://localhost/api/labs",
    ),
  );
}

describe("a marker's further units (#1785)", () => {
  it("refuses a reading in a unit nobody said how to read", async () => {
    const marker = await seedCount();
    const res = await addReading(marker.id, 4.6, "mil/mm3");
    expect(res.status).toBe(422);
    expect(await getPrismaClient().labResult.count()).toBe(1);
  });

  it("stores the factor, then writes a reading in that unit converted", async () => {
    const prisma = getPrismaClient();
    const marker = await seedCount();
    const { PUT, GET } = await import("@/app/api/biomarkers/[id]/route");

    const put = await PUT(
      json(
        { units: [{ unit: "mil/mm3", factor: 1000 }] },
        `http://localhost/api/biomarkers/${marker.id}`,
        "PUT",
      ),
      params(marker.id),
    );
    expect(put.status).toBe(200);
    expect((await put.json()).data.units).toEqual([
      { unit: "mil/mm3", factor: 1000 },
    ]);

    const res = await addReading(marker.id, 4.6, "mil/mm3");
    expect(res.status).toBe(201);

    const rows = await prisma.labResult.findMany({
      where: { biomarkerId: marker.id },
      orderBy: { takenAt: "asc" },
      select: {
        value: true,
        unit: true,
        sourceValue: true,
        sourceUnit: true,
        sourceReferenceLow: true,
        sourceReferenceHigh: true,
      },
    });
    expect(rows).toEqual([
      // The reading stored before keeps its value and unit.
      {
        value: 4800,
        unit: "10^3/µL",
        sourceValue: null,
        sourceUnit: null,
        sourceReferenceLow: null,
        sourceReferenceHigh: null,
      },
      // The new one is in the marker's unit, the printed figure beside it,
      // its printed window moved with it.
      {
        value: 4600,
        unit: "10^3/µL",
        sourceValue: 4.6,
        sourceUnit: "mil/mm3",
        sourceReferenceLow: 4300,
        sourceReferenceHigh: 5900,
      },
    ]);

    // Every reader of the marker reads the converted number: the detail's
    // trend runs over both readings in one unit.
    const detail = await (
      await GET(
        new NextRequest(`http://localhost/api/biomarkers/${marker.id}`),
        params(marker.id),
      )
    ).json();
    expect(detail.data.units).toEqual([{ unit: "mil/mm3", factor: 1000 }]);
  });

  it("writes stored readings again when a factor is corrected or added", async () => {
    const prisma = getPrismaClient();
    const marker = await seedCount();
    const { PUT, GET } = await import("@/app/api/biomarkers/[id]/route");
    const putUnits = (units: { unit: string; factor: number }[]) =>
      PUT(
        json({ units }, `http://localhost/api/biomarkers/${marker.id}`, "PUT"),
        params(marker.id),
      );
    // A reading stored as printed under another unit, from before every
    // reading was converted on write.
    await prisma.labResult.create({
      data: {
        userId: USER_ID,
        biomarkerId: marker.id,
        analyte: "Erythrocytes",
        value: 5,
        unit: "/pL",
        takenAt: new Date("2026-11-01T08:00:00.000Z"),
      },
    });
    // And one in a unit nothing converts: it stays, and the trend leaves it out.
    await prisma.labResult.create({
      data: {
        userId: USER_ID,
        biomarkerId: marker.id,
        analyte: "Erythrocytes",
        value: 9,
        unit: "g/L",
        takenAt: new Date("2026-09-01T08:00:00.000Z"),
      },
    });

    // A factor off by a thousand, then a reading in that unit.
    expect((await putUnits([{ unit: "mil/mm3", factor: 1 }])).status).toBe(200);
    expect((await addReading(marker.id, 4.6, "mil/mm3")).status).toBe(201);

    // Corrected, with the other unit added beside it.
    expect(
      (
        await putUnits([
          { unit: "mil/mm3", factor: 1000 },
          { unit: "/pL", factor: 1000 },
        ])
      ).status,
    ).toBe(200);

    const rows = await prisma.labResult.findMany({
      where: { biomarkerId: marker.id },
      orderBy: { takenAt: "asc" },
      select: {
        value: true,
        unit: true,
        sourceValue: true,
        sourceUnit: true,
        sourceReferenceLow: true,
        sourceReferenceHigh: true,
      },
    });
    expect(rows).toEqual([
      {
        value: 9,
        unit: "g/L",
        sourceValue: null,
        sourceUnit: null,
        sourceReferenceLow: null,
        sourceReferenceHigh: null,
      },
      // In the marker's unit from the start: untouched.
      {
        value: 4800,
        unit: "10^3/µL",
        sourceValue: null,
        sourceUnit: null,
        sourceReferenceLow: null,
        sourceReferenceHigh: null,
      },
      // Stored as printed: now converted, the printed figure kept.
      {
        value: 5000,
        unit: "10^3/µL",
        sourceValue: 5,
        sourceUnit: "/pL",
        sourceReferenceLow: null,
        sourceReferenceHigh: null,
      },
      // Converted with the wrong factor: written again from what it printed.
      {
        value: 4600,
        unit: "10^3/µL",
        sourceValue: 4.6,
        sourceUnit: "mil/mm3",
        sourceReferenceLow: 4300,
        sourceReferenceHigh: 5900,
      },
    ]);

    // Changed twice more, the printed figures stay as they were and the
    // stored numbers follow each factor exactly.
    const converted = () =>
      prisma.labResult.findMany({
        where: { biomarkerId: marker.id, sourceUnit: { not: null } },
        orderBy: { takenAt: "asc" },
        select: {
          value: true,
          sourceValue: true,
          sourceUnit: true,
          sourceReferenceLow: true,
          sourceReferenceHigh: true,
        },
      });
    for (const [factor, pl, mil, low, high] of [
      [10, 5000, 46, 43, 59],
      [1000, 5000, 4600, 4300, 5900],
    ] as const) {
      expect(
        (
          await putUnits([
            { unit: "mil/mm3", factor },
            { unit: "/pL", factor: 1000 },
          ])
        ).status,
      ).toBe(200);
      expect(await converted()).toEqual([
        {
          value: pl,
          sourceValue: 5,
          sourceUnit: "/pL",
          sourceReferenceLow: null,
          sourceReferenceHigh: null,
        },
        {
          value: mil,
          sourceValue: 4.6,
          sourceUnit: "mil/mm3",
          sourceReferenceLow: low,
          sourceReferenceHigh: high,
        },
      ]);
    }

    // The trend reads the same series as the chart: three readings, not four.
    const detail = await (
      await GET(
        new NextRequest(`http://localhost/api/biomarkers/${marker.id}`),
        params(marker.id),
      )
    ).json();
    expect(detail.data.trend.n).toBe(3);
  });

  it("refuses the marker's own unit and keeps the set as it was", async () => {
    const prisma = getPrismaClient();
    const marker = await seedCount();
    const { PUT } = await import("@/app/api/biomarkers/[id]/route");
    const res = await PUT(
      json(
        { units: [{ unit: " 10^3/µL ", factor: 1 }] },
        `http://localhost/api/biomarkers/${marker.id}`,
        "PUT",
      ),
      params(marker.id),
    );
    expect(res.status).toBe(422);
    expect((await res.json()).meta.errorCode).toBe(
      "biomarkers.units.same_as_marker_unit",
    );
    expect(await prisma.biomarkerUnit.count()).toBe(0);
  });

  it("goes with the marker when the marker is deleted", async () => {
    const prisma = getPrismaClient();
    const marker = await seedCount();
    await prisma.biomarkerUnit.create({
      data: {
        userId: USER_ID,
        biomarkerId: marker.id,
        unit: "mil/mm3",
        unitNormalised: "mil/mm3",
        factor: 1000,
      },
    });
    const { DELETE } = await import("@/app/api/biomarkers/[id]/route");
    const res = await DELETE(
      new NextRequest(`http://localhost/api/biomarkers/${marker.id}`, {
        method: "DELETE",
      }),
      params(marker.id),
    );
    expect(res.status).toBe(200);
    expect(await prisma.biomarkerUnit.count()).toBe(0);
  });

  it("refuses a factor that is not above zero at the database too", async () => {
    const prisma = getPrismaClient();
    const marker = await seedCount();
    await expect(
      prisma.biomarkerUnit.create({
        data: {
          userId: USER_ID,
          biomarkerId: marker.id,
          unit: "mil/mm3",
          unitNormalised: "mil/mm3",
          factor: -1,
        },
      }),
    ).rejects.toThrow();
  });
});
