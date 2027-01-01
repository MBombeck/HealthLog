import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MGDL_PER_MMOL,
  OWNER,
  backUp,
  freshOwner,
  importCsv,
  listed,
  mergeMarkers,
  postReading,
  putMarker,
  putReading,
  restoreFrom,
  seedGlucose,
  toMgdl,
  toMmol,
} from "./marker-unit-helpers";
import { getPrismaClient } from "./setup";
vi.mock("next/headers", async () => {
  const { cookieJar, headerJar } = await import("./mock-next-headers");
  return {
    headers: vi.fn(async () => ({
      get: (n: string) => headerJar.get(n.toLowerCase()) ?? null,
    })),
    cookies: vi.fn(async () => ({
      get: (n: string) => {
        const value = cookieJar.get(n);
        return value ? { name: n, value } : undefined;
      },
      set: (n: string, v: string) => cookieJar.set(n, v),
      delete: (n: string) => cookieJar.delete(n),
    })),
  };
});
beforeEach(freshOwner);
const F = 1 / MGDL_PER_MMOL;
const near = (a: number, b: number) => Math.abs(a - b) < Math.abs(b) * 0.005;
const row = (id: string) =>
  getPrismaClient().labResult.findUniqueOrThrow({ where: { id } });
const date = async (id: string) =>
  (await getPrismaClient().biomarker.findUniqueOrThrow({ where: { id } }))
    .unitChangedAt;
const blob = (...l: string[]) =>
  new Blob([["date,analyte,value,unit", ...l].join("\n")]).stream();
const days = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
async function moved() {
  const s = await seedGlucose();
  expect((await putMarker(s.marker.id, toMmol)).status).toBe(200);
  return s;
}
const other = (unit: string, name = "Blood sugar") =>
  getPrismaClient().biomarker.create({
    data: { userId: OWNER, name, unit, analyteKey: "fasting-glucose" },
  });

describe("a merge carries the month in which a unit must be named", () => {
  it("a changed marker merged into an unchanged one: correction without a unit", async () => {
    const { marker, rows } = await moved();
    const target = await other("mmol/L");
    expect((await mergeMarkers(target.id, [marker.id])).status).toBe(200);
    const r = await putReading(rows.newest.id, { value: 104 });

    expect(r.status).toBe(409);
  });
  it("same, new value without a unit by the kept marker", async () => {
    const { marker } = await moved();
    const target = await other("mmol/L");
    await mergeMarkers(target.id, [marker.id]);
    const byOld = await postReading({ biomarkerId: marker.id, value: 104 });
    expect(byOld.status).not.toBe(201);
    const made = await postReading({ biomarkerId: target.id, value: 104 });
    expect(made.body.data).toMatchObject({ unit: "", unitMissing: true });
  });
  it("a merge that itself converts (no unit change at all): correction without a unit", async () => {
    const { marker, rows } = await seedGlucose();
    const target = await other("mmol/L");
    await getPrismaClient().biomarkerUnit.deleteMany({});
    expect((await mergeMarkers(target.id, [marker.id])).status).toBe(200);
    const r = await putReading(rows.newest.id, { value: 104 });

    expect(r.status).toBe(409);
  });
  it("the kept marker is dated anew; bare stays bare across merge + second change", async () => {
    const { marker } = await moved();
    const src = await other("mg/dL");
    const before = await date(marker.id);
    const bare = (await postReading({ biomarkerId: marker.id, value: 104 }))
      .body.data.id;
    expect((await mergeMarkers(marker.id, [src.id])).status).toBe(200);
    expect((await date(marker.id))!.getTime()).toBeGreaterThan(
      before!.getTime(),
    );
    expect((await putMarker(marker.id, toMgdl)).status).toBe(200);
    expect((await putMarker(marker.id, toMmol)).status).toBe(200);
    expect(await row(bare)).toMatchObject({ value: 104, unit: "" });
    expect((await date(marker.id))!.getTime()).toBeGreaterThan(
      before!.getTime(),
    );
    const r = await putReading(bare, { unit: "mg/dL" });

    expect(near(r.body.data.value, 104 * F)).toBe(true);
  });
  it("merged into a marker without a unit", async () => {
    const { marker } = await moved();
    const bare = (await postReading({ biomarkerId: marker.id, value: 104 }))
      .body.data.id;
    await getPrismaClient().labResult.deleteMany({
      where: { id: { not: bare } },
    });
    const target = await other("");
    expect((await mergeMarkers(target.id, [marker.id])).status).toBe(200);
    await putMarker(target.id, { unit: "mmol/L" });

    expect((await row(bare)).unit).toBe("");
  });
});

describe("the same file twice", () => {
  it("a bound without a unit", async () => {
    const { marker } = await moved();
    const file = () => blob("2026-08-10,Glucose,<7,");
    expect(await importCsv(file())).toMatchObject({ inserted: 1 });
    expect(await importCsv(file())).toMatchObject({
      inserted: 0,
      duplicates: 1,
    });
    const missing = (await listed(marker.id)).filter((x) => x.unitMissing);
    expect(missing.map((x) => x.valueText)).toEqual(["<7"]);
  });
});

describe("a number without its unit is compared with nothing", () => {
  it("medication efficacy line", async () => {
    const { marker } = await moved();
    await postReading({ biomarkerId: marker.id, value: 104 });
    const { getLabHistory } = await import("@/lib/mcp/rich-reads");
    const { labReadingsOnOneScale } =
      await import("@/lib/medications/efficacy/lab-series");
    const h = await getLabHistory(OWNER, { analyte: "Glucose" });
    const line = labReadingsOnOneScale(h.readings ?? []);

    expect(line.map((r) => r.value)).not.toContain(104);
    expect(line.length).toBe(4);
  });
  it("labs changes, briefing and Coach history between two bare values", async () => {
    const { marker } = await moved();
    await postReading({ biomarkerId: marker.id, value: 104, takenAt: days(4) });
    await postReading({ biomarkerId: marker.id, value: 5.2, takenAt: days(2) });
    const { GET } = await import("@/app/api/insights/labs-changes/route");
    const c = (await (await GET()).json()).data;

    const { readLabsBriefingBlock } =
      await import("@/lib/insights/feature-blocks");
    const b = await readLabsBriefingBlock(OWNER, Date.now());

    const { buildLabsSnapshotBlock } =
      await import("@/lib/ai/coach/labs-snapshot");
    const coach = await buildLabsSnapshotBlock(OWNER, new Date(), undefined, {
      analyte: "Glucose",
    });
    expect(coach?.recent).toHaveLength(1);
    expect(coach?.recent[0]).toMatchObject({ value: 5.2, unit: "" });
    expect(coach?.recent[0]).not.toHaveProperty("history");
    expect(JSON.stringify(c.changes)).not.toContain("104");
    expect(
      b === undefined || JSON.stringify(b).includes("falling") === false,
    ).toBe(true);
  });
  it("a value without a unit keeps its report's own range, which moves once it is named", async () => {
    const { marker } = await moved();
    const r = await postReading({
      biomarkerId: marker.id,
      value: 104,
      sourceReferenceLow: 74,
      sourceReferenceHigh: 100,
    });

    const named = await putReading(r.body.data.id, { unit: "mg/dL" });

    expect(near(named.body.data.sourceReferenceHigh, 100 * F)).toBe(true);
  });
});

describe("a range sent with the new unit", () => {
  it.each([true, false])(
    "app editor: unit changed, both old bounds sent along (readings: %s)",
    async (withReadings) => {
      const { marker } = await seedGlucose();
      if (!withReadings) await getPrismaClient().labResult.deleteMany({});
      const r = await putMarker(marker.id, {
        name: "Glucose",
        unit: "mmol/L",
        lowerBound: 70,
        upperBound: 99,
        context: null,
        panel: null,
      });

      if (r.status === 200)
        expect(near(r.body.data.upperBound, 99 * F)).toBe(true);
    },
  );
  it("both old bounds sent with the agreed change", async () => {
    const { marker } = await seedGlucose();
    const r = await putMarker(marker.id, {
      ...toMmol,
      lowerBound: 70,
      upperBound: 99,
    });

    expect(near(r.body.data.upperBound, 99 * F)).toBe(true);
  });
  it("web form: upper 99 to 110 and unit to mmol/L in one save", async () => {
    const { marker } = await seedGlucose();
    const { buildBiomarkerBody } =
      await import("@/components/labs/biomarker-form-body");
    const body = buildBiomarkerBody(
      {
        name: "Glucose",
        unit: "mmol/L",
        lower: 70,
        upper: 110,
        panel: "",
        context: "",
      },
      {
        unit: "mg/dL",
        lowerBound: 70,
        upperBound: 99,
        panel: null,
        context: null,
      },
    );
    const r = await putMarker(marker.id, {
      ...body,
      unitConversion: { from: "mg/dL" },
    });

    expect(near(r.body.data.upperBound, 110 * F)).toBe(true);
  });
});

describe("a bound such as <5", () => {
  it("a corrected bound without a unit", async () => {
    const { marker } = await moved();
    const made = await postReading({
      biomarkerId: marker.id,
      valueText: "<5",
      unit: "mmol/L",
    });
    const r = await putReading(made.body.data.id, { valueText: "<90" });

    expect(r.status === 409 || r.body.data.unit !== "mmol/L").toBe(true);
  });
  it("names its own unit, and is never converted", async () => {
    const { marker } = await moved();
    const bare = await postReading({ biomarkerId: marker.id, valueText: "<5" });
    expect(bare.body.data).toMatchObject({ unit: "", unitMissing: true });
    const kept = await putReading(bare.body.data.id, { valueText: "<6" });
    expect(kept.body.data).toMatchObject({
      valueText: "<6",
      unitMissing: true,
    });
    expect(
      (await putReading(bare.body.data.id, { unit: "1" })).body.meta.errorCode,
    ).toBe("labs.unit.mismatch");
    const old = await putReading(bare.body.data.id, { unit: "mg/dL" });
    expect(old.body.data).toMatchObject({
      valueText: "<6 mg/dL",
      unit: "mg/dL",
      unitMissing: false,
    });
  });
  it("on a marker found by name, whose unit never changed, misses nothing", async () => {
    await seedGlucose();
    const sent = { analyte: "Glucose", valueText: "<5" };
    const made = await postReading(sent);
    expect(made.status).toBe(201);
    expect(made.body.data.unitMissing).toBe(false);
  });
  it("from before any unit change reads as it always did, and keeps that unit", async () => {
    const prisma = getPrismaClient();
    const m = await prisma.biomarker.create({
      data: { userId: OWNER, name: "CRP", unit: "" },
    });
    const made = await postReading({ biomarkerId: m.id, valueText: "<5" });
    await putMarker(m.id, { unit: "mg/L" });
    const shown = async () => {
      const [r] = await listed(m.id);
      return [r.valueText, r.unit, r.unitMissing];
    };
    expect(await shown()).toEqual(["<5", "mg/L", false]);
    const change = await putMarker(m.id, {
      unit: "mg/dL",
      unitConversion: { from: "mg/L", factor: 0.1 },
    });
    expect(change.status).toBe(200);
    expect(await shown()).toEqual(["<5 mg/L", "mg/L", false]);
    expect((await row(made.body.data.id)).unit).toBe("mg/L");
  });
});

/** A bound written before any unit change, when none was asked for. */
const olderBound = (biomarkerId: string) =>
  getPrismaClient().labResult.create({
    data: {
      userId: OWNER,
      biomarkerId,
      analyte: "Glucose",
      valueText: "<5",
      unit: "",
      takenAt: new Date("2026-01-05T08:00:00.000Z"),
    },
  });
const bounds = async (id: string) =>
  (await listed(id))
    .filter((r) => r.valueText !== null)
    .map((r) => [r.valueText, r.unit, r.unitMissing]);

describe("a restore that brings the former unit back", () => {
  it("counts as a change of the unit, now", async () => {
    const { marker, rows } = await seedGlucose();
    await olderBound(marker.id);
    const file = await backUp();
    await putMarker(marker.id, toMmol);
    // Long ago, so that only the restore itself can date the marker.
    await getPrismaClient().biomarker.update({
      where: { id: marker.id },
      data: { unitChangedAt: new Date(Date.now() - 90 * 86_400_000) },
    });
    await restoreFrom(file);
    const m = await getPrismaClient().biomarker.findFirstOrThrow({
      where: { name: "Glucose" },
    });
    expect(m.unit).toBe("mg/dL");
    const made = await postReading({ biomarkerId: m.id, value: 5.2 });
    expect(made.body.data).toMatchObject({ unit: "", unitMissing: true });
    expect((await putReading(rows.newest.id, { value: 5.3 })).status).toBe(409);
    expect(await bounds(m.id)).toContainEqual(["<5", "mg/dL", false]);
  });
  it("into the same unit keeps the later date of the two", async () => {
    const { marker } = await seedGlucose();
    await putMarker(marker.id, toMmol);
    await putMarker(marker.id, toMgdl);
    const file = await backUp();
    await putMarker(marker.id, toMmol);
    await putMarker(marker.id, toMgdl);
    const held = await date(marker.id);
    await restoreFrom(file);
    expect(await date(marker.id)).toEqual(held);
  });
});

describe("a bound from before a merge that dates the marker", () => {
  it("keeps the unit it was read in", async () => {
    const { marker } = await seedGlucose();
    await olderBound(marker.id);
    const target = await other("mmol/L");
    expect((await mergeMarkers(target.id, [marker.id])).status).toBe(200);
    expect(await bounds(target.id)).toContainEqual([
      "<5 mg/dL",
      "mg/dL",
      false,
    ]);
  });
});

describe("a merge of text results in another unit", () => {
  it("starts the month anew, also shortly before it ends", async () => {
    const { marker } = await seedGlucose();
    await putMarker(marker.id, toMmol);
    const source = await other("mg/dL");
    await getPrismaClient().biomarker.update({
      where: { id: marker.id },
      data: { unitChangedAt: new Date(Date.now() - 29 * 86_400_000) },
    });
    expect((await mergeMarkers(marker.id, [source.id])).status).toBe(200);
    const at = (await date(marker.id))!.getTime();
    expect(Date.now() - at).toBeLessThan(86_400_000);
  });
});

describe("a client that shows 15 digits and sends them back", () => {
  const short = (n: number | null) => Number(n!.toPrecision(15));
  const stored = (id: string) =>
    getPrismaClient().biomarker.findUniqueOrThrow({ where: { id } });

  it("changes no range: renamed within the month", async () => {
    const { marker } = await seedGlucose();
    await putMarker(marker.id, toMmol);
    const held = await stored(marker.id);
    expect(short(held.lowerBound)).not.toBe(held.lowerBound);
    const res = await putMarker(marker.id, {
      name: "Glucose fasting",
      lowerBound: short(held.lowerBound),
      upperBound: short(held.upperBound),
    });
    expect(res.status).toBe(200);
    expect(await stored(marker.id)).toMatchObject({
      lowerBound: held.lowerBound,
      upperBound: held.upperBound,
    });
  });
  it("changes no reading: what the report printed stays", async () => {
    const { marker, rows } = await seedGlucose();
    await putMarker(marker.id, toMmol);
    const held = await getPrismaClient().labResult.update({
      where: { id: rows.newest.id },
      data: { value: 5.494444506110488 },
    });
    expect(held.sourceValue).not.toBeNull();
    expect(short(held.value)).not.toBe(held.value);
    const res = await putReading(rows.newest.id, { value: short(held.value) });
    expect(res.status).toBe(200);
    expect(await row(rows.newest.id)).toMatchObject({
      value: held.value,
      sourceValue: held.sourceValue,
      sourceUnit: held.sourceUnit,
    });
  });
});

describe("the models that read lab values", () => {
  it("are told that the unit is missing", async () => {
    const { marker } = await seedGlucose();
    await putMarker(marker.id, toMmol);
    const made = await postReading({ biomarkerId: marker.id, value: 104 });
    const { readLabReading } = await import("@/lib/ai/coach/labs-snapshot");
    expect(await readLabReading(OWNER, made.body.data.id)).toMatchObject({
      value: 104,
      unit: "",
      unitMissing: true,
    });
    const { labsPanelEvidence } = await import("@/lib/jobs/reaction-line-labs");
    const lines = await labsPanelEvidence(OWNER, {
      occurredAt: new Date(made.body.data.takenAt),
      refId: null,
    });
    expect(lines).toContain("104 (unit missing).");
  });
});
