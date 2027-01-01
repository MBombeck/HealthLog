/**
 * A marker's unit changed together with its stored values (#1785), against a
 * real Postgres: asked first, converted in one transaction, read alike by
 * every surface, restorable digit by digit, and only by who may edit the
 * record.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { legacyStreamedBlobFrom } from "@/__tests__/helpers/legacy-backup-blob";
import type { DoctorReportData } from "@/lib/doctor-report-types";
import { labsCsvQuerySchema } from "@/lib/validations/record-import";

import { cookieJar } from "./mock-next-headers";
import { POST as RESTORE_BACKUP } from "./restore-job-driver";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";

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

const OWNER = "user-unit-change";
const MGDL_PER_MMOL = 18.0182;

async function signIn(userId: string) {
  const session = await getPrismaClient().session.create({
    data: { userId, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
  return session;
}

beforeEach(async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  cookieJar.clear();
  await prisma.user.create({
    data: { id: OWNER, username: "unit-change", email: "uc@example.test" },
  });
  await signIn(OWNER);
});

const params = (id: string) => ({ params: Promise.resolve({ id }) });

function request(method: string, path: string, body?: unknown) {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function putMarker(id: string, body: unknown) {
  const { PUT } = await import("@/app/api/biomarkers/[id]/route");
  const res = await PUT(
    request("PUT", `/api/biomarkers/${id}`, body),
    params(id),
  );
  return { status: res.status, body: await res.json() };
}

async function putReading(id: string, body: unknown) {
  const { PUT } = await import("@/app/api/labs/[id]/route");
  const res = await PUT(request("PUT", `/api/labs/${id}`, body), params(id));
  return { status: res.status, body: await res.json() };
}

async function postReading(body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/labs/route");
  const res = await POST(
    request("POST", "/api/labs", {
      takenAt: "2026-12-20T08:00:00.000Z",
      ...body,
    }),
  );
  return { status: res.status, body: await res.json() };
}

/**
 * Glucose in mg/dL with every kind of reading a marker can hold: typed, with
 * a printed window, converted from a third unit on its way in, a bound, a
 * word, and a deleted one.
 */
async function seedGlucose() {
  const prisma = getPrismaClient();
  const marker = await prisma.biomarker.create({
    data: {
      userId: OWNER,
      name: "Glucose",
      unit: "mg/dL",
      lowerBound: 70,
      upperBound: 99,
      analyteKey: "fasting-glucose",
      units: {
        create: {
          userId: OWNER,
          unit: "strip",
          unitNormalised: "strip",
          factor: 1.7,
        },
      },
    },
  });
  const reading = (day: string, data: object) =>
    prisma.labResult.create({
      data: {
        userId: OWNER,
        biomarkerId: marker.id,
        analyte: "Glucose",
        unit: "mg/dL",
        takenAt: new Date(`2026-${day}T08:00:00.000Z`),
        ...data,
      },
    });
  const rows = {
    atLimit: await reading("01-10", {
      value: 99,
      referenceLow: 70,
      referenceHigh: 99,
    }),
    printed: await reading("02-10", {
      value: 104.3,
      sourceReferenceLow: 74,
      sourceReferenceHigh: 104.3,
      sourceReferenceText: "74 - 104,3",
    }),
    third: await reading("03-10", {
      value: 61.3 * 1.7,
      sourceValue: 61.3,
      sourceUnit: "strip",
    }),
    bound: await reading("04-10", { value: null, valueText: "<0.5" }),
    word: await reading("05-10", { value: null, valueText: "negative" }),
    deleted: await reading("06-10", { value: 88, deletedAt: new Date() }),
    newest: await reading("07-10", { value: 100 }),
  };
  return { marker, rows };
}

const COLUMNS = {
  id: true,
  value: true,
  valueText: true,
  unit: true,
  referenceLow: true,
  referenceHigh: true,
  sourceReferenceLow: true,
  sourceReferenceHigh: true,
  sourceReferenceText: true,
  sourceValue: true,
  sourceUnit: true,
  takenAt: true,
  deletedAt: true,
  analyte: true,
  source: true,
} as const;

/** Everything the change may touch, as stored. */
async function stored(markerId: string) {
  const prisma = getPrismaClient();
  const marker = await prisma.biomarker.findUniqueOrThrow({
    where: { id: markerId },
    select: {
      name: true,
      unit: true,
      lowerBound: true,
      upperBound: true,
      analyteKey: true,
      units: { select: { unit: true, factor: true } },
    },
  });
  const readings = await prisma.labResult.findMany({
    where: { biomarkerId: markerId },
    orderBy: { takenAt: "asc" },
    select: COLUMNS,
  });
  return { marker, readings };
}

const toMmol = { unit: "mmol/L", unitConversion: { from: "mg/dL" } };
const toMgdl = { unit: "mg/dL", unitConversion: { from: "mmol/L" } };

describe("asking before a marker's unit changes", () => {
  it("names how many values change and one of them before and after, and writes nothing", async () => {
    const { marker } = await seedGlucose();
    const before = await stored(marker.id);
    const res = await putMarker(marker.id, { unit: "mmol/L" });
    expect(res.status).toBe(422);
    expect(res.body.meta).toMatchObject({
      errorCode: "biomarkers.unit.locked",
      readingCount: 4,
      conversion: { from: "mg/dL", factorNeeded: false, value: 100 },
    });
    expect(res.body.meta.conversion.converted).toBeCloseTo(
      100 / MGDL_PER_MMOL,
      2,
    );
    expect(await stored(marker.id)).toEqual(before);
  });

  it("asks again when the yes was given for another unit", async () => {
    const { marker } = await seedGlucose();
    const before = await stored(marker.id);
    const res = await putMarker(marker.id, {
      unit: "mmol/L",
      unitConversion: { from: "g/L" },
    });
    expect(res.status).toBe(422);
    expect(res.body.meta.conversion.from).toBe("mg/dL");
    expect(await stored(marker.id)).toEqual(before);
  });

  it("does not guess a pair nothing knows", async () => {
    const { marker } = await seedGlucose();
    const before = await stored(marker.id);
    for (const unitConversion of [undefined, { from: "mg/dL" }]) {
      const res = await putMarker(marker.id, { unit: "drops", unitConversion });
      expect(res.status).toBe(422);
      expect(res.body.meta.conversion).toEqual({
        from: "mg/dL",
        factorNeeded: true,
        value: 100,
        converted: null,
      });
    }
    expect(await stored(marker.id)).toEqual(before);
  });

  it("keeps a marker with values from losing its unit", async () => {
    const { marker } = await seedGlucose();
    const res = await putMarker(marker.id, {
      unit: "1",
      unitConversion: { from: "mg/dL", factor: 1 },
    });
    expect(res.status).toBe(422);
    expect(res.body.meta.conversion).toBeUndefined();
    expect((await stored(marker.id)).marker.unit).toBe("mg/dL");
  });
});

describe("the change", () => {
  it("moves values, windows, range and factors together and keeps what was printed", async () => {
    const { marker, rows } = await seedGlucose();
    const prisma = getPrismaClient();
    await prisma.insightStatusCache.create({
      data: {
        userId: OWNER,
        metric: `biomarker:${marker.id}`,
        locale: "en",
        dateKey: "2026-12-20",
      },
    });
    const res = await putMarker(marker.id, toMmol);
    expect(res.status).toBe(200);

    const after = await stored(marker.id);
    const k = res.body.data.upperBound / 99;
    expect(k).toBeCloseTo(1 / MGDL_PER_MMOL, 4);
    expect(after.marker).toMatchObject({
      unit: "mmol/L",
      analyteKey: "fasting-glucose",
    });
    expect(after.marker.lowerBound).toBeCloseTo(70 * k, 9);
    expect(after.marker.units).toEqual([
      { unit: "strip", factor: expect.closeTo(1.7 * k, 9) },
    ]);

    const row = (id: string) => after.readings.find((r) => r.id === id)!;
    expect(row(rows.printed.id)).toMatchObject({
      value: expect.closeTo(104.3 * k, 9),
      unit: "mmol/L",
      sourceValue: 104.3,
      sourceUnit: "mg/dL",
      sourceReferenceLow: expect.closeTo(74 * k, 9),
      sourceReferenceHigh: expect.closeTo(104.3 * k, 9),
      sourceReferenceText: "74 - 104,3",
    });
    expect(row(rows.third.id)).toMatchObject({
      value: expect.closeTo(61.3 * 1.7 * k, 9),
      unit: "mmol/L",
      sourceValue: 61.3,
      sourceUnit: "strip",
    });
    expect(row(rows.deleted.id)).toMatchObject({
      value: expect.closeTo(88 * k, 9),
      unit: "mmol/L",
    });
    // Text results are not touched at all.
    for (const kept of [rows.bound, rows.word]) {
      expect(row(kept.id)).toMatchObject({
        value: null,
        valueText: kept.valueText,
        unit: "mg/dL",
        sourceUnit: null,
      });
    }
    // What a model wrote about the old numbers is gone.
    expect(await prisma.insightStatusCache.count()).toBe(0);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "biomarker.update" },
    });
    expect(JSON.stringify(audit.details)).toContain("reconvertedReadings");
  });

  it("gives back every digit when the unit is changed back, as often as you like", async () => {
    const { marker } = await seedGlucose();
    const before = await stored(marker.id);
    for (let i = 0; i < 3; i++) {
      expect((await putMarker(marker.id, toMmol)).status).toBe(200);
      expect((await putMarker(marker.id, toMgdl)).status).toBe(200);
      expect(await stored(marker.id)).toEqual(before);
    }
  });

  it("takes the person's factor, reads later reports in the old unit by it, and goes back without asking for one", async () => {
    const { marker } = await seedGlucose();
    const before = await stored(marker.id);
    const res = await putMarker(marker.id, {
      unit: "drops",
      unitConversion: { from: "mg/dL", factor: 0.37 },
    });
    expect(res.status).toBe(200);
    expect(res.body.data.units).toEqual([
      { unit: "strip", factor: 0.629 },
      { unit: "mg/dL", factor: 0.37 },
    ]);
    expect(res.body.data.upperBound).toBe(36.63);

    const late = await postReading({
      biomarkerId: marker.id,
      value: 200,
      unit: "mg/dl",
    });
    expect(late.status).toBe(201);
    expect(late.body.data).toMatchObject({
      value: 74,
      unit: "drops",
      sourceValue: 200,
      sourceUnit: "mg/dl",
    });
    const ask = await putMarker(marker.id, { unit: "mg/dL" });
    expect(ask.body.meta.conversion).toMatchObject({
      factorNeeded: false,
      value: 74,
      converted: 200,
    });
    const back = await putMarker(marker.id, {
      unit: "mg/dL",
      unitConversion: { from: "drops" },
    });
    expect(back.status).toBe(200);
    const after = await stored(marker.id);
    const added = after.readings.pop()!;
    expect(added).toMatchObject({
      value: 200,
      unit: "mg/dL",
      sourceValue: null,
      sourceUnit: null,
    });
    expect(after.readings).toEqual(before.readings);
    expect({ ...after.marker, units: [] }).toEqual({
      ...before.marker,
      units: [],
    });
    // The factor works both ways from now on.
    expect(after.marker.units).toHaveLength(2);
    expect(after.marker.units).toContainEqual({ unit: "strip", factor: 1.7 });
  });

  it("converts HbA1c, whose scales have an offset, and refuses it beside units it cannot carry", async () => {
    const prisma = getPrismaClient();
    const marker = await prisma.biomarker.create({
      data: { userId: OWNER, name: "HbA1c", unit: "%", upperBound: 5.7 },
    });
    await prisma.labResult.create({
      data: {
        userId: OWNER,
        biomarkerId: marker.id,
        analyte: "HbA1c",
        value: 6.5,
        unit: "%",
        takenAt: new Date("2026-05-01T08:00:00.000Z"),
      },
    });
    const change = { unit: "mmol/mol", unitConversion: { from: "%" } };
    const done = await putMarker(marker.id, change);
    expect(done.status).toBe(200);
    expect(done.body.data.upperBound).toBeCloseTo(38.8, 1);
    expect((await stored(marker.id)).readings[0]!.value).toBeCloseTo(47.5, 1);
    expect(
      (
        await putMarker(marker.id, {
          unit: "%",
          unitConversion: { from: "mmol/mol" },
        })
      ).status,
    ).toBe(200);
    const back = await stored(marker.id);
    expect(back.marker.upperBound).toBe(5.7);
    expect(back.readings[0]!.value).toBe(6.5);

    await putMarker(marker.id, { units: [{ unit: "pct", factor: 1 }] });
    const refused = await putMarker(marker.id, change);
    expect(refused.status).toBe(422);
    expect(refused.body.meta.errorCode).toBe("biomarkers.unit.notConvertible");
    expect((await stored(marker.id)).marker.unit).toBe("%");
  });

  it("takes a bound the edit sends as already in the new unit", async () => {
    const { marker } = await seedGlucose();
    const res = await putMarker(marker.id, {
      ...toMmol,
      lowerBound: null,
      upperBound: 5.6,
    });
    expect(res.body.data).toMatchObject({ lowerBound: null, upperBound: 5.6 });
  });

  it("writes all of it or nothing", async () => {
    const { marker, rows } = await seedGlucose();
    const prisma = getPrismaClient();
    const before = await stored(marker.id);
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION refuse_one() RETURNS trigger AS $$ BEGIN IF NEW.id = '${rows.newest.id}' THEN RAISE EXCEPTION 'disk full'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`,
    );
    await prisma.$executeRawUnsafe(
      "CREATE TRIGGER refuse_one BEFORE UPDATE ON lab_results FOR EACH ROW EXECUTE FUNCTION refuse_one()",
    );
    try {
      expect((await putMarker(marker.id, toMmol)).status).toBe(500);
      expect(await stored(marker.id)).toEqual(before);
    } finally {
      await prisma.$executeRawUnsafe("DROP TRIGGER refuse_one ON lab_results");
      await prisma.$executeRawUnsafe("DROP FUNCTION refuse_one()");
    }
  });
});

describe("every reader after the change", () => {
  it("states the converted number in the new unit, and a bound in the unit it was printed in", async () => {
    const { marker, rows } = await seedGlucose();
    expect((await putMarker(marker.id, toMmol)).status).toBe(200);
    const mmol = 100 / MGDL_PER_MMOL;
    const latest = { value: expect.closeTo(mmol, 2), unit: "mmol/L" };

    const { GET: LIST } = await import("@/app/api/labs/route");
    const list = (
      await (
        await LIST(request("GET", `/api/labs?biomarkerId=${marker.id}`))
      ).json()
    ).data.results as Array<Record<string, unknown>>;
    expect(list[0]).toMatchObject({
      ...latest,
      converted: true,
      sourceValue: 100,
      sourceUnit: "mg/dL",
      rangeStatus: "above",
    });
    const listed = (id: string) => list.find((r) => r.id === id);
    // A value on the limit of its range stays on it.
    expect(listed(rows.atLimit.id)).toMatchObject({ rangeStatus: "in-range" });
    expect(listed(rows.printed.id)).toMatchObject({
      rangeStatus: "in-range",
      sourceReferenceText: null,
      printedReferenceText: "74 - 104,3",
    });
    expect(listed(rows.bound.id)).toMatchObject({
      valueText: "<0.5 mg/dL",
      unit: "mg/dL",
      referenceHigh: null,
    });
    expect(listed(rows.word.id)).toMatchObject({ valueText: "negative" });

    const { loadLabOverview } = await import("@/lib/labs/overview");
    const [overview] = await loadLabOverview(OWNER);
    expect(overview!.latest).toMatchObject(latest);
    expect(overview!.trend.every((v) => v === null || (v > 4 && v < 7))).toBe(
      true,
    );

    const { GET: DETAIL } = await import("@/app/api/biomarkers/[id]/route");
    const detail = await (
      await DETAIL(
        request("GET", `/api/biomarkers/${marker.id}`),
        params(marker.id),
      )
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
    expect(series).toMatchObject({ unit: "mmol/L", excluded: 0 });
    expect(series.points).toHaveLength(4);
    expect(series.points.at(-1).value).toBeCloseTo(mmol, 2);

    const { loadLabResults } =
      await import("@/lib/doctor-report/clinical-records");
    const report = await loadLabResults(
      OWNER,
      new Date("2026-01-01T00:00:00Z"),
      new Date("2026-12-31T00:00:00Z"),
      "Europe/Berlin",
    );
    expect(report).toMatchObject([latest]);
    const untilApril = await loadLabResults(
      OWNER,
      new Date("2026-01-01T00:00:00Z"),
      new Date("2026-04-30T00:00:00Z"),
      "Europe/Berlin",
    );

    const { labObservations } = await import("@/lib/fhir/resources/labs");
    const fhir = (labResults: DoctorReportData["labResults"]) =>
      labObservations({ labResults } as DoctorReportData, () => "x")[0];
    expect(fhir(report)).toMatchObject({
      valueQuantity: latest,
    });
    expect(fhir(untilApril)).toMatchObject({
      valueCodeableConcept: { text: "<0.5 mg/dL" },
    });

    const { readLabReading } = await import("@/lib/ai/coach/labs-snapshot");
    expect(await readLabReading(OWNER, rows.newest.id)).toMatchObject(latest);
    expect(await readLabReading(OWNER, rows.bound.id)).toMatchObject({
      valueText: "<0.5 mg/dL",
    });
  });

  it("survives a backup and its restore, and still goes back", async () => {
    const { marker } = await seedGlucose();
    const before = await stored(marker.id);
    await putMarker(marker.id, toMmol);
    const changed = await stored(marker.id);
    const prisma = getPrismaClient();
    const { streamFullBackupJson } =
      await import("@/lib/export/full-backup-stream");
    const data = await legacyStreamedBlobFrom(async (write) => {
      await streamFullBackupJson(prisma, OWNER, write, {
        purpose: "disaster-recovery",
        exportedAt: new Date(),
      });
    });
    await prisma.user.delete({ where: { id: OWNER } });
    await prisma.user.create({
      data: {
        id: OWNER,
        username: "unit-change",
        email: "uc@example.test",
        role: "ADMIN",
      },
    });
    await signIn(OWNER);
    const backup = await prisma.dataBackup.create({
      data: { userId: OWNER, type: "UNIT_CHANGE", data },
    });
    const res = await RESTORE_BACKUP(
      new Request(`http://localhost/api/admin/backups/${backup.id}/restore`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: "RESTORE" }),
      }) as never,
      params(backup.id),
    );
    expect(res.status).toBe(200);
    expect(await stored(marker.id)).toEqual(changed);
    await signIn(OWNER);
    expect((await putMarker(marker.id, toMgdl)).status).toBe(200);
    expect(await stored(marker.id)).toEqual(before);
  });

  it("knows a report imported again in the old unit, and keeps a bound in its unit", async () => {
    const { marker } = await seedGlucose();
    await putMarker(marker.id, toMmol);
    const { importLabsCsv } = await import("@/lib/import/labs-csv");
    const count = () => getPrismaClient().labResult.count();
    const had = await count();
    const report = await importLabsCsv({
      userId: OWNER,
      tz: "Europe/Berlin",
      maxBytes: 100_000,
      query: labsCsvQuerySchema.parse({
        analyte: 1,
        value: 2,
        unit: 3,
        date: 0,
        dateOrder: "iso",
      }),
      stream: new Blob([
        [
          "date,analyte,value,unit",
          "2026-07-10,Glucose,100,mg/dL",
          "2026-08-10,Glucose,110,mg/dL",
          "2026-09-10,Glucose,<10,mg/dL",
        ].join("\n"),
      ]).stream(),
    });
    expect(report).toMatchObject({ inserted: 2 });
    expect(await count()).toBe(had + 2);
    const { readings } = await stored(marker.id);
    expect(readings.at(-2)).toMatchObject({
      value: expect.closeTo(110 / MGDL_PER_MMOL, 2),
      unit: "mmol/L",
      sourceValue: 110,
    });
    expect(readings.at(-1)).toMatchObject({ valueText: "<10", unit: "mg/dL" });
  });
});

describe("a form opened before the change", () => {
  it("does not store its number in the new unit", async () => {
    const { marker, rows } = await seedGlucose();
    await putMarker(marker.id, toMmol);
    const before = await stored(marker.id);
    const res = await putReading(rows.newest.id, { value: 95, unit: "mg/dL" });
    expect(res.status).toBe(409);
    expect(res.body.meta.errorCode).toBe("biomarkers.unit.moved");
    expect(await stored(marker.id)).toEqual(before);
    const ok = await putReading(rows.newest.id, { value: 5.2, unit: "mmol/L" });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ value: 5.2, sourceValue: null });
  });

  it("leaves a bound sent back untouched as it is stored", async () => {
    const { marker, rows } = await seedGlucose();
    await putMarker(marker.id, toMmol);
    const res = await putReading(rows.bound.id, {
      valueText: "<0.5 mg/dL",
      takenAt: "2026-04-11T08:00:00.000Z",
    });
    expect(res.status).toBe(200);
    const row = await getPrismaClient().labResult.findUniqueOrThrow({
      where: { id: rows.bound.id },
    });
    expect(row.valueText).toBe("<0.5");
    expect(row.takenAt.toISOString()).toBe("2026-04-11T08:00:00.000Z");
  });
});

describe("two writers at once", () => {
  async function waitForLockWaiter() {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const rows = await getPrismaClient().$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (Number(rows[0]!.n) > 0) return;
      if (Date.now() > deadline) throw new Error("nobody waits for the lock");
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  it("refuses the change when the marker's factors moved under it", async () => {
    const { marker } = await seedGlucose();
    const prisma = getPrismaClient();
    let change: ReturnType<typeof putMarker> | undefined;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM biomarkers WHERE id = ${marker.id} FOR UPDATE`;
      change = putMarker(marker.id, toMmol);
      await waitForLockWaiter();
      await tx.biomarkerUnit.updateMany({ data: { factor: 1.8 } });
    });
    const res = await change!;
    expect(res.status).toBe(409);
    const after = await stored(marker.id);
    expect(after.marker).toMatchObject({
      unit: "mg/dL",
      units: [{ unit: "strip", factor: 1.8 }],
    });
    expect(after.readings.every((r) => r.unit === "mg/dL")).toBe(true);
  });

  it("refuses an edit made against the unit the marker had before", async () => {
    const { marker } = await seedGlucose();
    const prisma = getPrismaClient();
    let edit: ReturnType<typeof putMarker> | undefined;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM biomarkers WHERE id = ${marker.id} FOR UPDATE`;
      // Names the unit it read; written now, it would relabel mmol/L values.
      edit = putMarker(marker.id, { name: "Blood sugar", unit: "mg/dL" });
      await waitForLockWaiter();
      await tx.biomarker.update({
        where: { id: marker.id },
        data: { unit: "mmol/L" },
      });
    });
    expect((await edit!).status).toBe(409);
    expect((await stored(marker.id)).marker).toMatchObject({
      name: "Glucose",
      unit: "mmol/L",
    });
  });

  it("does not let an edit of a reading land in the new unit", async () => {
    const { marker, rows } = await seedGlucose();
    const prisma = getPrismaClient();
    let change: ReturnType<typeof putMarker> | undefined;
    let edit: ReturnType<typeof putReading> | undefined;
    await prisma.$transaction(async (tx) => {
      // Hold one reading: the change waits with the marker and the earlier
      // readings locked, and the edit of another one waits behind it.
      await tx.$queryRaw`SELECT id FROM lab_results WHERE id = ${rows.newest.id} FOR UPDATE`;
      change = putMarker(marker.id, toMmol);
      await waitForLockWaiter();
      edit = putReading(rows.newest.id, { value: 95 });
      await new Promise((r) => setTimeout(r, 500));
    });
    const [changed, edited] = await Promise.all([change!, edit!]);
    expect(changed.status).toBe(200);
    const row = await prisma.labResult.findUniqueOrThrow({
      where: { id: rows.newest.id },
    });
    expect(row.unit).toBe("mmol/L");
    // Either the edit came first and was converted, or it was refused.
    if (edited.status === 200) {
      expect(row.value).toBeCloseTo(95 / MGDL_PER_MMOL, 2);
    } else {
      expect(edited.status).toBe(409);
      expect(row.value).toBeCloseTo(100 / MGDL_PER_MMOL, 2);
    }
  });
});

describe("who may change it", () => {
  async function delegate(access: "READ" | "WRITE" | "MANAGE") {
    const user = await getPrismaClient().user.create({
      data: { username: `d-${access}`, email: `d-${access}@example.test` },
    });
    const { inviteGrant, acceptGrant } = await import("@/lib/sharing/grants");
    const invited = await inviteGrant({
      grantorId: OWNER,
      granteeId: user.id,
      access,
      scope: null,
    });
    await acceptGrant({ grantId: invited.id, granteeId: user.id });
    const session = await signIn(user.id);
    await switchSessionTo(session.id, OWNER);
    return user;
  }

  it.each(["READ", "WRITE"] as const)("refuses %s access", async (access) => {
    const { marker } = await seedGlucose();
    const before = await stored(marker.id);
    await delegate(access);
    const res = await putMarker(marker.id, toMmol);
    expect(res.status).toBe(403);
    expect(await stored(marker.id)).toEqual(before);
  });

  it("refuses somebody else's marker", async () => {
    const { marker } = await seedGlucose();
    const stranger = await getPrismaClient().user.create({
      data: { username: "stranger", email: "stranger@example.test" },
    });
    await signIn(stranger.id);
    expect((await putMarker(marker.id, toMmol)).status).toBe(404);
  });

  it("lets somebody who manages the record, and files it under them", async () => {
    const { marker } = await seedGlucose();
    const manager = await delegate("MANAGE");
    expect((await putMarker(marker.id, toMmol)).status).toBe(200);
    const audit = await getPrismaClient().auditLog.findFirstOrThrow({
      where: { action: "biomarker.update" },
    });
    expect(audit).toMatchObject({ userId: OWNER, actorUserId: manager.id });
  });
});
