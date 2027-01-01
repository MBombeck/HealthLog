/**
 * A number that names no unit, shortly after its marker was given another one
 * (#1785), against a real Postgres: a new one is kept without a unit and no
 * reader fills one in, an edit is refused, and naming the unit puts it right.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DoctorReportData } from "@/lib/doctor-report-types";

import {
  MGDL_PER_MMOL,
  OWNER,
  backUpAndRestore,
  deleteReading,
  freshOwner,
  importCsv,
  listed,
  mergeMarkers,
  params,
  postReading,
  putMarker,
  putReading,
  request,
  seedGlucose,
  stored,
  toMgdl,
  toMmol,
  undoDelete,
} from "./marker-unit-helpers";
import { getPrismaClient } from "./setup";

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

beforeEach(freshOwner);

const TAKEN_AT = "2026-12-20T08:00:00.000Z";

/** Glucose moved to mmol/L, then 104 from an app that still shows mg/dL. */
async function unstated(sent: Record<string, unknown> = { value: 104 }) {
  const { marker, rows } = await seedGlucose();
  expect((await putMarker(marker.id, toMmol)).status).toBe(200);
  const res = await postReading({ biomarkerId: marker.id, ...sent });
  expect(res.status).toBe(201);
  return { marker, rows, late: res.body.data as Record<string, unknown> };
}

const row = (id: unknown) =>
  getPrismaClient().labResult.findUniqueOrThrow({
    where: { id: id as string },
  });

const csv = (...lines: string[]) =>
  new Blob([["date,analyte,value,unit", ...lines].join("\n")]).stream();

describe("a new number without a unit", () => {
  it("is kept bare, without the marker's unit or range", async () => {
    const { late } = await unstated();
    expect(late).toMatchObject({
      value: 104,
      unit: "",
      rangeStatus: "unknown",
      referenceLow: null,
      referenceHigh: null,
      converted: false,
    });
    expect(await row(late.id)).toMatchObject({
      value: 104,
      unit: "",
      referenceHigh: null,
    });
  });

  it("is kept bare as a bound too", async () => {
    const { late } = await unstated({ valueText: "<104" });
    expect(late).toMatchObject({ valueText: "<104", unit: "" });
    const word = await postReading({
      biomarkerId: late.biomarkerId,
      valueText: "negative",
    });
    expect(word.body.data).toMatchObject({ unit: "mmol/L" });
  });

  it("is the marker's again once the month is over, and always with a unit", async () => {
    const { marker } = await unstated();
    const same = await postReading({
      biomarkerId: marker.id,
      value: 5.4,
      unit: "mmol/L",
    });
    expect(same.body.data).toMatchObject({ value: 5.4, unit: "mmol/L" });
    const old = await postReading({
      biomarkerId: marker.id,
      value: 104,
      unit: "mg/dL",
    });
    expect(old.body.data).toMatchObject({ unit: "mmol/L", sourceValue: 104 });
    await getPrismaClient().biomarker.update({
      where: { id: marker.id },
      data: { unitChangedAt: new Date(Date.now() - 31 * 86_400_000) },
    });
    const later = await postReading({ biomarkerId: marker.id, value: 5.5 });
    expect(later.body.data).toMatchObject({ value: 5.5, unit: "mmol/L" });
  });

  it("answers a repeated request as the first time and writes nothing", async () => {
    const { marker } = await seedGlucose();
    const { POST } = await import("@/app/api/labs/route");
    const send = async () => {
      const req = request("POST", "/api/labs", {
        biomarkerId: marker.id,
        value: 91,
        takenAt: TAKEN_AT,
      });
      req.headers.set(
        "idempotency-key",
        "11111111-2222-4333-8444-555555555555",
      );
      const res = await POST(req);
      return { status: res.status, data: (await res.json()).data };
    };
    const first = await send();
    expect(first.data).toMatchObject({ value: 91, unit: "mg/dL" });
    await putMarker(marker.id, toMmol);
    const again = await send();
    expect(again.data).toEqual(first.data);
    expect(
      await getPrismaClient().labResult.count({
        where: { takenAt: new Date(TAKEN_AT) },
      }),
    ).toBe(1);
  });
});

describe("no reader fills in the marker's unit", () => {
  it("lists, the series, reports, the Coach and the cards", async () => {
    const { marker, late } = await unstated();
    const id = late.id as string;
    const bare = { value: 104, unit: "" };

    expect((await listed(marker.id))[0]).toMatchObject({
      id,
      ...bare,
      rangeStatus: "unknown",
    });
    const { loadLabOverview } = await import("@/lib/labs/overview");
    const [overview] = await loadLabOverview(OWNER);
    expect(overview!.latest).toMatchObject(bare);
    expect(overview!.trend).not.toContain(104);

    const { GET: DETAIL } = await import("@/app/api/biomarkers/[id]/route");
    const detail = await (
      await DETAIL(request("GET", "/x"), params(marker.id))
    ).json();
    expect(detail.data).toMatchObject({ unit: "mmol/L", trend: { n: 4 } });

    const { GET: SERIES } =
      await import("@/app/api/biomarkers/[id]/series/route");
    const { series } = (
      await (
        await SERIES(
          request("GET", `/api/biomarkers/${marker.id}/series?zoom=all`),
          params(marker.id),
        )
      ).json()
    ).data;
    expect(series).toMatchObject({ unit: "mmol/L", excluded: 1 });
    expect(series.points).toHaveLength(4);

    const { loadLabResults } =
      await import("@/lib/doctor-report/clinical-records");
    const labResults = await loadLabResults(
      OWNER,
      new Date("2026-01-01T00:00:00Z"),
      new Date("2026-12-31T00:00:00Z"),
      "Europe/Berlin",
    );
    expect(labResults).toMatchObject([
      { ...bare, referenceLow: null, referenceHigh: null },
    ]);
    const { labObservations } = await import("@/lib/fhir/resources/labs");
    const [observation] = labObservations(
      { labResults } as DoctorReportData,
      () => "x",
    );
    expect(observation!.valueQuantity).toEqual({ value: 104 });
    expect(observation!.referenceRange).toBeUndefined();

    const { readLabReading } = await import("@/lib/ai/coach/labs-snapshot");
    expect(await readLabReading(OWNER, id)).toMatchObject(bare);

    const { GET: CHANGES } =
      await import("@/app/api/insights/labs-changes/route");
    const changes = await (
      await CHANGES(request("GET", "/api/insights/labs-changes"))
    ).text();
    expect(changes).not.toMatch(/104[^}]*mmol/);
  });

  it("the next change, which leaves it alone and does not count it", async () => {
    const { marker, late } = await unstated();
    const ask = await putMarker(marker.id, { unit: "mg/dL" });
    expect(ask.body.meta.readingCount).toBe(4);
    expect((await putMarker(marker.id, toMgdl)).status).toBe(200);
    expect(await row(late.id)).toMatchObject({ value: 104, unit: "" });
    // It still is a number, so the marker cannot lose its unit over it.
    await getPrismaClient().labResult.deleteMany({
      where: { id: { not: late.id as string } },
    });
    expect((await putMarker(marker.id, { unit: "1" })).status).toBe(422);
  });

  it("a merge, an undone delete and a backup", async () => {
    const { marker, late } = await unstated();
    const id = late.id as string;
    await deleteReading(id);
    expect(await undoDelete(id)).toBe(1);
    expect(await row(id)).toMatchObject({ value: 104, unit: "" });

    const target = await getPrismaClient().biomarker.create({
      data: {
        userId: OWNER,
        name: "Blood sugar",
        unit: "mg/dL",
        upperBound: 99,
        analyteKey: "fasting-glucose",
      },
    });
    expect((await mergeMarkers(target.id, [marker.id])).status).toBe(200);
    expect(await row(id)).toMatchObject({ value: 104, unit: "" });
    expect((await listed(target.id))[0]).toMatchObject({
      value: 104,
      unit: "",
      rangeStatus: "unknown",
    });

    await putMarker(target.id, toMmol);
    const changedAt = async () =>
      (
        await getPrismaClient().biomarker.findUniqueOrThrow({
          where: { id: target.id },
        })
      ).unitChangedAt;
    const before = await changedAt();
    expect(before).not.toBeNull();
    await backUpAndRestore();
    expect(await row(id)).toMatchObject({ value: 104, unit: "" });
    expect(await changedAt()).toEqual(before);
  });
});

describe("the same figure in a known unit is another reading", () => {
  it("for an import", async () => {
    const { marker } = await unstated({
      value: 104,
      takenAt: "2026-12-20T12:00:00.000Z",
    });
    const report = await importCsv(csv("2026-12-20,Glucose,104,mg/dL"));
    expect(report).toMatchObject({ inserted: 1, duplicates: 0 });
    const again = await importCsv(csv("2026-12-20,Glucose,104,mg/dL"));
    expect(again).toMatchObject({ inserted: 0, duplicates: 1 });
    expect(
      (await listed(marker.id))
        .slice(0, 2)
        .map((r) => r.unit)
        .sort(),
    ).toEqual(["", "mmol/L"]);
  });

  it("for a scanned report", async () => {
    const { marker } = await unstated();
    const { POST } = await import("@/app/api/labs/ocr/commit/route");
    const commit = async () =>
      (
        await (
          await POST(
            request("POST", "/api/labs/ocr/commit", {
              rows: [
                {
                  analyte: "Glucose",
                  biomarkerId: marker.id,
                  value: 104,
                  unit: "mg/dL",
                  takenAt: TAKEN_AT,
                },
              ],
            }),
          )
        ).json()
      ).data;
    expect((await commit()).inserted).toHaveLength(1);
    expect((await commit()).inserted).toHaveLength(0);
  });
});

describe("naming the unit afterwards", () => {
  it("makes it a reading of the marker, converted when it was the old unit", async () => {
    const { late } = await unstated();
    const res = await putReading(late.id as string, { unit: "mg/dL" });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      value: expect.closeTo(104 / MGDL_PER_MMOL, 2),
      unit: "mmol/L",
      sourceValue: 104,
      sourceUnit: "mg/dL",
      rangeStatus: "above",
    });
  });

  it("takes the marker's own unit as it is, with a corrected number", async () => {
    const { late } = await unstated({ value: 5.4 });
    const res = await putReading(late.id as string, {
      value: 5.3,
      unit: "mmol/L",
    });
    expect(res.body.data).toMatchObject({
      value: 5.3,
      unit: "mmol/L",
      converted: false,
      rangeStatus: "in-range",
    });
  });

  it("refuses a unit nothing converts, and keeps a correction without one bare", async () => {
    const { late } = await unstated();
    const id = late.id as string;
    const refused = await putReading(id, { unit: "drops" });
    expect(refused.status).toBe(422);
    expect(refused.body.meta.errorCode).toBe("labs.unit.mismatch");
    expect(await row(id)).toMatchObject({ value: 104, unit: "" });
    const typo = await putReading(id, { value: 105 });
    expect(typo.body.data).toMatchObject({ value: 105, unit: "" });
  });
});

describe("an edit without a unit", () => {
  const moved = (res: { status: number; body: { meta?: unknown } }) => {
    expect(res.status).toBe(409);
    expect(res.body.meta).toMatchObject({
      errorCode: "biomarkers.unit.moved",
    });
  };

  it("does not correct a stored value or its printed range", async () => {
    const { marker, rows } = await seedGlucose();
    await putMarker(marker.id, toMmol);
    const before = await stored(marker.id);
    moved(await putReading(rows.newest.id, { value: 104, note: null }));
    moved(await putReading(rows.newest.id, { sourceReferenceHigh: 104 }));
    expect(await stored(marker.id)).toEqual(before);
    // The value sent back as it is, or no number at all, is no correction.
    const shown = before.readings.find((r) => r.id === rows.newest.id)!.value;
    for (const body of [{ value: shown }, { note: "fasting" }]) {
      expect((await putReading(rows.newest.id, body)).status).toBe(200);
    }
    const ranged = await putReading(rows.newest.id, {
      sourceReferenceHigh: 104,
      unit: "mg/dL",
    });
    expect(ranged.body.data.sourceReferenceHigh).toBeCloseTo(
      104 / MGDL_PER_MMOL,
      2,
    );
  });

  it("does not set the marker's range or factors", async () => {
    const { marker } = await seedGlucose();
    await putMarker(marker.id, toMmol);
    const before = await stored(marker.id);
    moved(
      await putMarker(marker.id, {
        name: "Blood sugar",
        lowerBound: 70,
        upperBound: 99,
        hidden: false,
      }),
    );
    moved(
      await putMarker(marker.id, {
        units: [
          { unit: "strip", factor: 1.7 },
          { unit: "kit", factor: 2 },
        ],
      }),
    );
    moved(
      await putMarker(marker.id, {
        units: [{ unit: "kit", factor: 2 }],
        numbersUnit: "mg/dL",
      }),
    );
    expect(await stored(marker.id)).toEqual(before);

    const { lowerBound, upperBound } = before.marker;
    const rename = await putMarker(marker.id, {
      name: "Blood sugar",
      lowerBound,
      upperBound,
    });
    expect(rename.status).toBe(200);
    const old = await putMarker(marker.id, {
      upperBound: 105,
      numbersUnit: "mg/dL",
    });
    expect(old.body.data.upperBound).toBeCloseTo(105 / MGDL_PER_MMOL, 2);
    const fresh = await putMarker(marker.id, {
      upperBound: 5.6,
      numbersUnit: "mmol/L",
    });
    expect(fresh.body.data.upperBound).toBe(5.6);
  });
});
