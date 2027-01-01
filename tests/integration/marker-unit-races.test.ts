/**
 * A marker's unit change beside the other writers of the same marker (#1785),
 * against a real Postgres, and what a marker without live numbers keeps.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  MGDL_PER_MMOL,
  OWNER,
  deleteReading,
  freshOwner,
  importCsv,
  listed,
  mergeMarkers,
  params,
  postReading,
  putMarker,
  request,
  seedGlucose,
  stored,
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

describe("an import under way", () => {
  it("reads a further unit by the factor it had for the unit it stores in", async () => {
    const { marker } = await seedGlucose();
    const text = new TextEncoder();
    let step = 0;
    const report = await importCsv(
      new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            if (step === 0) {
              controller.enqueue(
                text.encode(
                  "date,analyte,value,unit\n2026-08-10,Glucose,60,strip\n",
                ),
              );
            } else if (step === 1) {
              expect((await putMarker(marker.id, toMmol)).status).toBe(200);
              controller.enqueue(
                text.encode(
                  "2026-08-11,Glucose,111,mg/dL\n2026-08-12,Glucose,6.5,mmol/L\n",
                ),
              );
            } else {
              controller.close();
            }
            step += 1;
          },
        },
        { highWaterMark: 0 },
      ),
    );
    expect(report).toMatchObject({ inserted: 3 });
    const values = (await listed(marker.id)).slice(0, 3);
    expect(values.map((r) => r.unit)).toEqual(["mmol/L", "mmol/L", "mmol/L"]);
    expect(values[0]!.value).toBeCloseTo(6.5, 6);
    expect(values[1]!.value).toBeCloseTo(111 / MGDL_PER_MMOL, 2);
    expect(values[2]!.value).toBeCloseTo((60 * 1.7) / MGDL_PER_MMOL, 2);
  });
});

describe("a merge at the same time", () => {
  it("never carries a factor of the old unit onto the new one", async () => {
    const prisma = getPrismaClient();
    const { marker } = await seedGlucose();
    const source = await prisma.biomarker.create({
      data: {
        userId: OWNER,
        name: "Old sugar",
        unit: "mg/dL",
        units: {
          create: {
            userId: OWNER,
            unit: "kit",
            unitNormalised: "kit",
            factor: 2,
          },
        },
      },
    });
    const reading = await prisma.labResult.create({
      data: {
        userId: OWNER,
        biomarkerId: source.id,
        analyte: "Old sugar",
        value: 90,
        unit: "mg/dL",
        takenAt: new Date("2026-03-01T08:00:00Z"),
      },
    });
    let merge: ReturnType<typeof mergeMarkers> | undefined;
    let change: ReturnType<typeof putMarker> | undefined;
    await prisma.$transaction(
      async (tx) => {
        // The merge has read everything and waits to move this reading.
        await tx.$queryRaw`SELECT id FROM lab_results WHERE id = ${reading.id} FOR UPDATE`;
        merge = mergeMarkers(marker.id, [source.id]);
        await new Promise((r) => setTimeout(r, 1_500));
        // Not awaited here: it waits for the merge, which waits for this lock.
        change = putMarker(marker.id, toMmol);
        await new Promise((r) => setTimeout(r, 1_500));
      },
      { timeout: 30_000 },
    );
    expect((await merge!).status).toBe(200);
    // The merge brought a factor the change was not planned with.
    const status = (await change!).status;
    expect([200, 409]).toContain(status);
    if (status === 409) {
      expect((await putMarker(marker.id, toMmol)).status).toBe(200);
    }
    const after = await stored(marker.id);
    expect(after.marker.unit).toBe("mmol/L");
    const late = await postReading({
      biomarkerId: marker.id,
      value: 50,
      unit: "kit",
    });
    expect(late.status).toBe(201);
    expect(late.body.data.value).toBeCloseTo(100 / MGDL_PER_MMOL, 2);
  });
});

describe("a delete at the same time", () => {
  it("is never an error", async () => {
    const { DELETE } = await import("@/app/api/biomarkers/[id]/route");
    for (let i = 0; i < 6; i++) {
      await getPrismaClient().biomarker.deleteMany({});
      await getPrismaClient().labResult.deleteMany({});
      const { marker } = await seedGlucose();
      const [change, removed] = await Promise.all([
        putMarker(marker.id, toMmol),
        DELETE(request("DELETE", "/x"), params(marker.id)),
      ]);
      expect([200, 404, 409]).toContain(change.status);
      expect(removed.status).toBe(200);
      expect(await getPrismaClient().labResult.count()).toBe(0);
    }
  });
});

describe("a marker without live numbers", () => {
  const glucose = () =>
    getPrismaClient().biomarker.create({
      data: {
        userId: OWNER,
        name: "Glucose",
        unit: "mg/dL",
        lowerBound: 70,
        upperBound: 99,
        analyteKey: "fasting-glucose",
      },
    });

  it.each(["none", "deleted", "text"])(
    "takes its range along (%s)",
    async (kind) => {
      const marker = await glucose();
      const reading =
        kind === "none"
          ? null
          : (
              await postReading({
                biomarkerId: marker.id,
                ...(kind === "text"
                  ? { valueText: "negative" }
                  : { value: 90 }),
              })
            ).body.data;
      if (kind === "deleted") await deleteReading(reading.id);
      const res = await putMarker(marker.id, { unit: "mmol/L" });
      expect(res.status).toBe(200);
      expect(res.body.data.upperBound).toBeCloseTo(99 / MGDL_PER_MMOL, 2);
      const first = await postReading({
        biomarkerId: marker.id,
        value: 5.2,
        unit: "mmol/L",
      });
      expect(first.body.data.rangeStatus).toBe("in-range");
      if (kind === "deleted") {
        expect(await undoDelete(reading.id)).toBe(1);
        const back = (await listed(marker.id)).find((r) => r.id === reading.id);
        expect(back).toMatchObject({ unit: "mmol/L", sourceValue: 90 });
      }
    },
  );

  it("drops a range nothing converts", async () => {
    const marker = await glucose();
    const res = await putMarker(marker.id, { unit: "drops" });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ lowerBound: null, upperBound: null });
  });
});

describe("a bound that names its unit in the text", () => {
  it("keeps that unit when it arrives over FHIR", async () => {
    const { marker } = await seedGlucose();
    await putMarker(marker.id, toMmol);
    const { writeFhirLabReadings } =
      await import("@/lib/labs/fhir-import/write");
    await writeFhirLabReadings({
      userId: OWNER,
      tz: "Europe/Berlin",
      readings: [
        {
          externalId: "fhir:x1",
          analyte: "Glucose",
          loinc: null,
          catalogKey: null,
          value: null,
          valueText: "<10 mg/dL",
          unit: "mg/dL",
          takenAt: new Date("2026-11-01T08:00:00Z"),
          sourceReferenceLow: null,
          sourceReferenceHigh: null,
          sourceReferenceText: null,
          panel: null,
          note: null,
        },
      ],
    });
    expect((await listed(marker.id))[0]).toMatchObject({
      valueText: "<10 mg/dL",
      unit: "mg/dL",
    });
  });
});
