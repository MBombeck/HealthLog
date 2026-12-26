/**
 * The app and device behind an Apple Health sample, its meal time, and gzip
 * bodies, against real Postgres, from the request to every reader.
 *
 *   - the origin lands in the shape a Health Connect row has and reads back in
 *     the list, the CSV and a restored backup; the meal context reaches the
 *     report;
 *   - a sample sent again completes what its row lacks and replaces nothing,
 *     a row deleted in HealthLog stays as it is;
 *   - an `export.zip` import, whose records carry only an app version, leaves
 *     a stored origin standing;
 *   - a reading a direct integration already delivered is a duplicate;
 *   - a gzip body does what the plain one does, under the same cap.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import type { MeasurementType } from "@/generated/prisma/client";
import { encrypt } from "@/lib/crypto";
import { readNote } from "@/lib/crypto/note-cipher";
import { collectDoctorReportData } from "@/lib/doctor-report-data";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { streamParseExportXml } from "@/lib/measurements/import-apple-health-export";
import { selectionFromLeaves } from "@/lib/report-selection/selection";
import { parseBackupPayload } from "@/lib/validations/backup";
import { POST as RESTORE } from "./restore-job-driver";

import { contractExample } from "./contract-example";
import { cookieJar, headerJar } from "./mock-next-headers";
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

const prisma = getPrismaClient();
let userId: string;

beforeEach(async () => {
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  const owner = await prisma.user.create({
    data: {
      username: "ah-origin",
      email: "ah-origin@example.test",
      timezone: "UTC",
      role: "ADMIN",
    },
  });
  userId = owner.id;
  const session = await prisma.session.create({
    data: { userId, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
});

/** A disaster-recovery backup of the account, restored over an emptied one. */
async function backupAndRestore(empty: () => Promise<unknown>): Promise<void> {
  const { payload } = await buildFullBackupPayload(prisma, userId, {
    purpose: "disaster-recovery",
  });
  const parsed = parseBackupPayload(JSON.stringify(payload));
  const backup = await prisma.dataBackup.create({
    data: {
      userId,
      type: "ORIGIN_ROUND_TRIP",
      data: encrypt(JSON.stringify(parsed)),
    },
  });
  await empty();
  const res = await RESTORE(
    new Request(`http://localhost/api/admin/backups/${backup.id}/restore`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: "RESTORE" }),
    }) as unknown as Parameters<typeof RESTORE>[0],
    { params: Promise.resolve({ id: backup.id }) },
  );
  expect(res.status).toBe(200);
}

const AT = "2026-06-01T08:00:00.000Z";
const SCALE = {
  sourceBundleId: "com.withings.wiScaleNG",
  deviceManufacturer: "Withings",
  deviceModel: "Body+",
  recordingMethod: "AUTOMATIC",
};
const SCALE_ORIGIN = "com.withings.wiScaleNG|Withings Body+";

function weight(externalId: string, extra: Record<string, unknown> = {}) {
  return {
    hkIdentifier: "HKQuantityTypeIdentifierBodyMass",
    value: 74.2,
    unit: "kg",
    startDate: AT,
    endDate: AT,
    externalId,
    externalSourceVersion: "iPhone17,1",
    ...extra,
  };
}

function glucose(externalId: string, extra: Record<string, unknown> = {}) {
  return {
    hkIdentifier: "HKQuantityTypeIdentifierBloodGlucose",
    value: 132,
    unit: "mg/dL",
    startDate: AT,
    endDate: AT,
    externalId,
    ...extra,
  };
}

async function send(
  body: BodyInit,
  headers: Record<string, string> = {},
): Promise<Response> {
  const { POST } = await import("@/app/api/measurements/batch/route");
  return POST(
    new NextRequest("http://localhost/api/measurements/batch", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    }),
  );
}

async function post(...entries: unknown[]) {
  return postAs(null, ...entries);
}

/** As {@link post}, and hands both bodies on as the example `example`. */
async function postAs(example: string | null, ...entries: unknown[]) {
  const res = await send(JSON.stringify({ entries }));
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    data: { entries: Array<{ status: string; reason?: string }> };
  };
  if (example) {
    contractExample(example, "request", { entries });
    contractExample(example, "response", body);
  }
  return body.data.entries.map((e) =>
    e.reason ? `${e.status}:${e.reason}` : e.status,
  );
}

const rowOf = (externalId: string) =>
  prisma.measurement.findFirstOrThrow({ where: { userId, externalId } });

describe("origin and meal time, from the phone to every reader", () => {
  it("stores, lists, exports, reports and restores them", async () => {
    expect(
      await postAs(
        "measurements-batch",
        weight("w-1", SCALE),
        glucose("g-1", {
          glucoseMealTime: "postprandial",
          sourceBundleId: "com.lifescan.reveal",
          externalSourceVersion: "iPhone17,1",
          recordingMethod: "MANUAL",
        }),
        glucose("g-2", {
          startDate: "2026-06-01T11:00:00.000Z",
          endDate: "2026-06-01T11:00:00.000Z",
          value: 95,
          glucoseMealTime: "preprandial",
        }),
      ),
    ).toEqual(["inserted", "inserted", "inserted"]);

    expect(await rowOf("w-1")).toMatchObject({
      externalSourceVersion: SCALE_ORIGIN,
      recordingMethod: "AUTOMATIC",
    });
    expect(await rowOf("g-1")).toMatchObject({
      externalSourceVersion: "com.lifescan.reveal|iPhone17,1",
      recordingMethod: "MANUAL",
      glucoseContext: "POSTPRANDIAL",
    });
    // Before a meal is not fasting: kept, without a context.
    expect((await rowOf("g-2")).glucoseContext).toBeNull();

    const { GET: LIST } = await import("@/app/api/measurements/route");
    const list = (await (
      await LIST(
        new NextRequest("http://localhost/api/measurements?type=WEIGHT"),
      )
    ).json()) as {
      data: { measurements: Array<Record<string, unknown>> };
    };
    contractExample("measurements", "response", list);
    expect(list.data.measurements[0]).toMatchObject({
      externalSourceVersion: SCALE_ORIGIN,
      recordingMethod: "AUTOMATIC",
    });

    const { GET: CSV } = await import("@/app/api/export/measurements/route");
    const csv = await (
      await CSV(
        new Request("http://localhost/api/export/measurements") as Parameters<
          typeof CSV
        >[0],
      )
    ).text();
    expect(csv).toContain("Withings · Withings Body+");
    expect(csv).toContain("OneTouch Reveal");

    const report = await collectDoctorReportData(
      userId,
      {
        start: new Date("2026-05-01T00:00:00.000Z"),
        end: new Date("2026-07-01T00:00:00.000Z"),
        days: 61,
      },
      selectionFromLeaves(["BLOOD_GLUCOSE", "GLUCOSE_PANEL"]),
    );
    expect(report.glucoseStats.POSTPRANDIAL).toMatchObject({
      count: 1,
      latest: 132,
    });
    expect(report.glucoseStats.FASTING).toBeUndefined();

    const before = await prisma.measurement.findMany({
      where: { userId },
      orderBy: { externalId: "asc" },
      select: {
        externalId: true,
        value: true,
        externalSourceVersion: true,
        recordingMethod: true,
        glucoseContext: true,
        syncVersion: true,
      },
    });
    await backupAndRestore(() =>
      prisma.measurement.deleteMany({ where: { userId } }),
    );
    expect(
      await prisma.measurement.findMany({
        where: { userId },
        orderBy: { externalId: "asc" },
        select: {
          externalId: true,
          value: true,
          externalSourceVersion: true,
          recordingMethod: true,
          glucoseContext: true,
          syncVersion: true,
        },
      }),
    ).toEqual(before);
  });

  it("leaves a day total, a manual entry and an old app's sample as they were", async () => {
    await post(
      {
        hkIdentifier: "HKQuantityTypeIdentifierStepCount",
        value: 4000,
        unit: "count",
        startDate: AT,
        endDate: AT,
        externalId: "stats:HKQuantityTypeIdentifierStepCount:2026-06-01",
        externalSourceVersion: "iPhone17,1",
        ...SCALE,
      },
      weight("m-1", { ...SCALE, source: "MANUAL", value: 70 }),
      weight("old-1", { value: 71, externalSourceVersion: "Watch7,1" }),
    );
    for (const [id, version] of [
      ["stats:HKQuantityTypeIdentifierStepCount:2026-06-01", "iPhone17,1"],
      ["m-1", "iPhone17,1"],
      ["old-1", "Watch7,1"],
    ]) {
      expect(await rowOf(id!)).toMatchObject({
        externalSourceVersion: version,
        recordingMethod: null,
      });
    }
  });
});

describe("a sample sent again", () => {
  it("completes a row that names only a phone, without a new sync version", async () => {
    await post(weight("w-1"));
    expect((await rowOf("w-1")).externalSourceVersion).toBe("iPhone17,1");
    expect(await post(weight("w-1", SCALE))).toEqual(["duplicate"]);
    expect(await rowOf("w-1")).toMatchObject({
      externalSourceVersion: SCALE_ORIGIN,
      recordingMethod: "AUTOMATIC",
      syncVersion: 1,
    });
    // An older app, another app and another method change nothing.
    await post(weight("w-1"));
    await post(
      weight("w-1", {
        sourceBundleId: "com.example.other",
        recordingMethod: "MANUAL",
      }),
    );
    expect(await rowOf("w-1")).toMatchObject({
      externalSourceVersion: SCALE_ORIGIN,
      recordingMethod: "AUTOMATIC",
      syncVersion: 1,
    });
  });

  it("leaves a row deleted in HealthLog alone", async () => {
    await post(weight("w-1"), glucose("g-1"));
    await prisma.measurement.updateMany({
      where: { userId },
      data: { deletedAt: new Date(), deletedByPersonAt: new Date() },
    });
    expect(
      await post(
        weight("w-1", SCALE),
        glucose("g-1", { glucoseMealTime: "postprandial" }),
      ),
    ).toEqual(["skipped:deleted_in_healthlog", "skipped:deleted_in_healthlog"]);
    expect((await rowOf("w-1")).externalSourceVersion).toBe("iPhone17,1");
    expect((await rowOf("g-1")).glucoseContext).toBeNull();
  });

  it("fills an untouched empty meal context and raises the sync version", async () => {
    const later = {
      value: 101,
      startDate: "2026-06-01T19:00:00.000Z",
      endDate: "2026-06-01T19:00:00.000Z",
    };
    await post(glucose("g-1"), glucose("g-2", later));
    // The person edited the second one, so its empty context is their word.
    await prisma.measurement.updateMany({
      where: { externalId: "g-2" },
      data: { value: 102, syncVersion: { increment: 1 } },
    });
    expect(
      await post(
        glucose("g-1", { glucoseMealTime: "postprandial" }),
        glucose("g-2", { ...later, glucoseMealTime: "postprandial" }),
      ),
    ).toEqual(["duplicate", "duplicate"]);
    expect(await rowOf("g-1")).toMatchObject({
      glucoseContext: "POSTPRANDIAL",
      syncVersion: 2,
    });
    expect(await rowOf("g-2")).toMatchObject({
      glucoseContext: null,
      syncVersion: 2,
    });
  });

  it("keeps origin and context when the sample comes back at another instant", async () => {
    await post(glucose("g-1", { ...SCALE, glucoseMealTime: "postprandial" }));
    expect(
      await post(
        glucose("g-1", {
          startDate: AT,
          endDate: "2026-06-01T08:05:00.000Z",
          value: 140,
        }),
      ),
    ).not.toContain("failed");
    expect(await rowOf("g-1")).toMatchObject({
      externalSourceVersion: SCALE_ORIGIN,
      recordingMethod: "AUTOMATIC",
      glucoseContext: "POSTPRANDIAL",
    });
  });
});

describe("an export import over synced readings", () => {
  async function importWeight(externalUuid: string | null, value: string) {
    const path = join(
      mkdtempSync(join(tmpdir(), "healthlog-origin-")),
      "export.xml",
    );
    writeFileSync(
      path,
      `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="en_US">
<Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Withings" sourceVersion="6.4.1" unit="kg" startDate="2026-06-01 08:00:00 +0000" endDate="2026-06-01 08:00:00 +0000" value="${value}">
${externalUuid ? `<MetadataEntry key="HKExternalUUID" value="${externalUuid}"/>` : ""}
</Record>
</HealthData>`,
    );
    return streamParseExportXml({
      xmlPath: path,
      userId,
      userTimezone: "UTC",
      prisma,
    });
  }

  it("updates the value and keeps the origin", async () => {
    await post(weight("5B0E2C2A-0000-4000-8000-000000000001", SCALE));
    await importWeight("5B0E2C2A-0000-4000-8000-000000000001", "74.9");
    const rows = await prisma.measurement.findMany({ where: { userId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      value: 74.9,
      externalSourceVersion: SCALE_ORIGIN,
    });
  });

  it("keeps the origin when it adopts the row at the same instant", async () => {
    await post(weight("5B0E2C2A-0000-4000-8000-000000000002", SCALE));
    await importWeight(null, "74.2");
    const rows = await prisma.measurement.findMany({ where: { userId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.externalSourceVersion).toBe(SCALE_ORIGIN);
  });
});

describe("a reading that also came from the direct integration", () => {
  const direct = (type: MeasurementType, value: number, ms = 1_000) =>
    prisma.measurement.create({
      data: {
        userId,
        type,
        value,
        unit: "kg",
        source: "WITHINGS",
        externalId: `withings:${type}`,
        measuredAt: new Date(Date.parse(AT) + ms),
      },
    });
  const pressure = (systolic: number, diastolic: number) =>
    (
      [
        ["Systolic", systolic],
        ["Diastolic", diastolic],
      ] as const
    ).map(([half, value]) => ({
      ...weight(`bp-${half}`, SCALE),
      hkIdentifier: `HKQuantityTypeIdentifierBloodPressure${half}`,
      unit: "mmHg",
      value,
    }));
  const live = async () =>
    (
      await prisma.measurement.findMany({
        where: { userId, deletedAt: null },
        select: { source: true, type: true },
      })
    )
      .map((r) => `${r.source}:${r.type}`)
      .sort();
  /** The step every provider sync ends its write with. */
  async function providerTail(...types: MeasurementType[]) {
    const { afterProviderWrite } =
      await import("@/lib/integrations/sync-kit/after-write");
    await afterProviderWrite({
      userId,
      provider: "withings",
      touched: types.map((type) => ({
        type,
        measuredAt: new Date(Date.parse(AT) + 1_000),
      })),
    });
  }

  it("answers duplicate and shows nothing new when the direct one came first", async () => {
    // The last places differ between the maker's API and its app.
    await direct("WEIGHT", 74.2000004);
    expect(
      await postAs("measurements-batch-direct", weight("w-1", SCALE)),
    ).toEqual(["duplicate:same_reading_other_source"]);
    expect(await live()).toEqual(["WITHINGS:WEIGHT"]);
  });

  it("leaves the direct one alone standing when the phone was faster", async () => {
    await post(weight("w-1", SCALE));
    await direct("WEIGHT", 74.2000004);
    await providerTail("WEIGHT");
    expect(await live()).toEqual(["WITHINGS:WEIGHT"]);
    const copy = await rowOf("w-1");
    expect(copy).toMatchObject({ deletedByPersonAt: null, syncVersion: 2 });
    expect(copy.deletedAt).not.toBeNull();
    // The phone sending it again is final and brings nothing back.
    expect(await post(weight("w-1", SCALE))).toEqual([
      "duplicate:same_reading_other_source",
    ]);
    expect(await live()).toEqual(["WITHINGS:WEIGHT"]);
  });

  it("stays one reading when an export brings the copy back", async () => {
    await post(weight("w-1", SCALE));
    await direct("WEIGHT", 74.2);
    await providerTail("WEIGHT");
    // What an import of the person's own export does to every deletion.
    await prisma.measurement.updateMany({
      where: { userId },
      data: { deletedAt: null },
    });
    const { afterBulkImport } = await import("@/lib/jobs/import-tail");
    await afterBulkImport(
      userId,
      { measuredSpan: { from: AT, to: AT }, perType: {} },
      "test",
    );
    expect(await live()).toEqual(["WITHINGS:WEIGHT"]);
  });

  it("touches no copy of another app, another value or another time", async () => {
    await post(
      weight("other-app", { sourceBundleId: "com.example.scale" }),
      weight("other-value", {
        ...SCALE,
        value: 74.3,
        startDate: "2026-06-01T08:00:02.000Z",
        endDate: "2026-06-01T08:00:02.000Z",
      }),
      weight("other-time", {
        ...SCALE,
        startDate: "2026-06-01T08:10:00.000Z",
        endDate: "2026-06-01T08:10:00.000Z",
      }),
      weight("unnamed", {
        startDate: "2026-06-01T08:00:01.000Z",
        endDate: "2026-06-01T08:00:01.000Z",
      }),
    );
    await direct("WEIGHT", 74.2);
    await providerTail("WEIGHT");
    expect(await live()).toHaveLength(5);
  });

  it("counts a blood pressure as one reading, in both orders", async () => {
    await direct("BLOOD_PRESSURE_SYS", 121);
    await direct("BLOOD_PRESSURE_DIA", 79);
    // Only the upper value agrees: another reading, stored whole.
    expect(await post(...pressure(121, 85))).toEqual(["inserted", "inserted"]);
    await providerTail("BLOOD_PRESSURE_SYS", "BLOOD_PRESSURE_DIA");
    expect(await live()).toHaveLength(4);
    await prisma.measurement.deleteMany({ where: { source: "APPLE_HEALTH" } });

    expect(await post(...pressure(121, 79))).toEqual([
      "duplicate:same_reading_other_source",
      "duplicate:same_reading_other_source",
    ]);
    await prisma.measurement.deleteMany({ where: { userId } });
    await post(...pressure(121, 79));
    await direct("BLOOD_PRESSURE_SYS", 121);
    await providerTail("BLOOD_PRESSURE_SYS");
    // The lower value is not there yet, so neither half goes.
    expect(await live()).toHaveLength(3);
    await direct("BLOOD_PRESSURE_DIA", 79);
    await providerTail("BLOOD_PRESSURE_SYS", "BLOOD_PRESSURE_DIA");
    expect(await live()).toEqual([
      "WITHINGS:BLOOD_PRESSURE_DIA",
      "WITHINGS:BLOOD_PRESSURE_SYS",
    ]);
  });

  const noteOf = async (where: { source: "WITHINGS" | "APPLE_HEALTH" }) => {
    const row = await prisma.measurement.findFirstOrThrow({
      where: { userId, ...where },
    });
    return readNote(row.notesEncrypted, row.notes);
  };
  const edit = async (externalId: string, body: Record<string, unknown>) => {
    const { PUT } = await import("@/app/api/measurements/[id]/route");
    const { id } = await rowOf(externalId);
    const res = await PUT(
      new NextRequest(`http://localhost/api/measurements/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id }) },
    );
    expect(res.status).toBe(200);
  };
  const remove = async (externalId: string) => {
    const { DELETE } = await import("@/app/api/measurements/[id]/route");
    const { id } = await rowOf(externalId);
    const res = await DELETE(
      new NextRequest(`http://localhost/api/measurements/${id}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id }) },
    );
    expect(res.status).toBe(200);
  };

  it("hands the person's note on the copy to the direct reading", async () => {
    await post(weight("w-1", SCALE));
    await edit("w-1", { notes: "after the run" });
    await direct("WEIGHT", 74.2);
    await providerTail("WEIGHT");
    expect(await live()).toEqual(["WITHINGS:WEIGHT"]);
    expect(await noteOf({ source: "WITHINGS" })).toBe("after the run");
    expect((await rowOf("withings:WEIGHT")).syncVersion).toBe(2);

    // Brought back by an export, the same note is no reason to keep two.
    await prisma.measurement.updateMany({
      where: { userId },
      data: { deletedAt: null },
    });
    await providerTail("WEIGHT");
    expect(await live()).toEqual(["WITHINGS:WEIGHT"]);
    expect((await rowOf("withings:WEIGHT")).syncVersion).toBe(2);
  });

  it("hands the copy's meal time to the direct reading", async () => {
    await post(
      glucose("g-1", {
        sourceBundleId: "com.fitbit.FitbitMobile",
        glucoseMealTime: "postprandial",
      }),
    );
    await prisma.measurement.create({
      data: {
        userId,
        type: "BLOOD_GLUCOSE",
        value: 132,
        unit: "mg/dL",
        source: "GOOGLE_HEALTH",
        externalId: "gh-1",
        measuredAt: new Date(AT),
      },
    });
    const { afterProviderWrite } =
      await import("@/lib/integrations/sync-kit/after-write");
    await afterProviderWrite({
      userId,
      provider: "google-health",
      touched: [{ type: "BLOOD_GLUCOSE", measuredAt: new Date(AT) }],
    });
    expect(await live()).toEqual(["GOOGLE_HEALTH:BLOOD_GLUCOSE"]);
    expect((await rowOf("gh-1")).glucoseContext).toBe("POSTPRANDIAL");
  });

  it("keeps both readings whole when each holds a note of its own", async () => {
    await post(...pressure(121, 79));
    await edit("bp-Systolic", { notes: "left arm" });
    await edit("bp-Diastolic", { notes: "sitting" });
    await direct("BLOOD_PRESSURE_SYS", 121);
    await direct("BLOOD_PRESSURE_DIA", 79);
    await edit("withings:BLOOD_PRESSURE_SYS", { notes: "right arm" });
    await providerTail("BLOOD_PRESSURE_SYS", "BLOOD_PRESSURE_DIA");
    expect(await live()).toHaveLength(4);
    const lower = await rowOf("withings:BLOOD_PRESSURE_DIA");
    expect(readNote(lower.notesEncrypted, lower.notes)).toBeNull();
  });

  it("does not bring back a direct reading the person deleted", async () => {
    await direct("WEIGHT", 74.2);
    expect(await post(weight("w-1", SCALE))).toEqual([
      "duplicate:same_reading_other_source",
    ]);
    await remove("withings:WEIGHT");
    expect(await post(weight("w-1", SCALE))).toEqual([
      "skipped:deleted_in_healthlog",
    ]);
    expect(await live()).toEqual([]);
    // A row the server itself retired is no such word of the person.
    await prisma.measurement.updateMany({
      where: { userId },
      data: { deletedByPersonAt: null },
    });
    expect(await post(weight("w-1", SCALE))).toEqual(["updated"]);
  });

  /** Copy first, then the direct reading, which retires the copy. */
  async function retiredCopy() {
    await post(weight("w-1", SCALE));
    await direct("WEIGHT", 74.2);
    await providerTail("WEIGHT");
    expect(await live()).toEqual(["WITHINGS:WEIGHT"]);
  }

  it("takes a retired copy again once the server dropped the direct reading", async () => {
    await retiredCopy();
    // A provider that takes its record back leaves a tombstone that is not
    // the person's (`whoop/webhook-handler.ts`, `oura/sync.ts`).
    await prisma.measurement.updateMany({
      where: { userId, source: "WITHINGS" },
      data: { deletedAt: new Date() },
    });
    expect(await post(weight("w-1", SCALE))).toEqual(["updated"]);
    expect(await live()).toEqual(["APPLE_HEALTH:WEIGHT"]);
  });

  it("keeps a retired copy out once the person deleted the direct reading", async () => {
    await retiredCopy();
    await remove("withings:WEIGHT");
    // An older app build names no app; the stored copy still does.
    for (const extra of [SCALE, {}]) {
      expect(await post(weight("w-1", extra))).toEqual([
        "skipped:deleted_in_healthlog",
      ]);
    }
    expect(await live()).toEqual([]);
  });

  it("takes the copy when the person ignores the direct source's range", async () => {
    // Ignoring a range hides what the source stored in it, as the person's
    // deletion. It speaks about that source, not about the phone's readings.
    await direct("WEIGHT", 74.2);
    const { addSyncExclusion } = await import("@/lib/sync-exclusions/service");
    await addSyncExclusion(userId, {
      source: "WITHINGS",
      type: "WEIGHT",
      fromAt: new Date(Date.parse(AT) - 3_600_000),
      toAt: new Date(Date.parse(AT) + 3_600_000),
    });
    expect(await live()).toEqual([]);
    expect(await post(weight("w-1", SCALE))).toEqual(["inserted"]);
    expect(await live()).toEqual(["APPLE_HEALTH:WEIGHT"]);
  });

  it("takes the copy again after a restore from before the integration", async () => {
    // Nothing remembers past the restore what the integration had delivered.
    await backupAndRestore(async () => {
      await direct("WEIGHT", 74.2);
      expect(await post(weight("w-1", SCALE))).toEqual([
        "duplicate:same_reading_other_source",
      ]);
    });
    expect(await live()).toEqual([]);
    expect(await post(weight("w-1", SCALE))).toEqual(["inserted"]);
    expect(await live()).toEqual(["APPLE_HEALTH:WEIGHT"]);
  });

  it("answers each half of a blood pressure by its own direct row", async () => {
    await direct("BLOOD_PRESSURE_SYS", 121);
    await direct("BLOOD_PRESSURE_DIA", 79);
    const at = new Date();
    await prisma.measurement.updateMany({
      where: { userId, type: "BLOOD_PRESSURE_DIA" },
      data: { deletedAt: at, deletedByPersonAt: at },
    });
    expect(await post(...pressure(121, 79))).toEqual([
      "duplicate:same_reading_other_source",
      "skipped:deleted_in_healthlog",
    ]);
  });

  it("retires a stored copy once the phone names its app", async () => {
    await post(weight("w-1"));
    await direct("WEIGHT", 74.2);
    await providerTail("WEIGHT");
    // Nothing proves the common maker yet.
    expect(await live()).toHaveLength(2);
    expect(await post(weight("w-1", SCALE))).toEqual([
      "duplicate:same_reading_other_source",
    ]);
    expect(await live()).toEqual(["WITHINGS:WEIGHT"]);
    expect(await rowOf("w-1")).toMatchObject({
      externalSourceVersion: SCALE_ORIGIN,
      deletedByPersonAt: null,
    });
    // The day's count follows the row that went.
    const day = await prisma.measurementRollup.findFirst({
      where: { userId, type: "WEIGHT", granularity: "DAY" },
    });
    expect(day?.count).toBe(1);
  });

  it("matches no heart rate sample by sample", async () => {
    await direct("PULSE", 61, 0);
    expect(
      await post({
        ...weight("hr-1", SCALE),
        hkIdentifier: "HKQuantityTypeIdentifierHeartRate",
        unit: "count/min",
        value: 61,
      }),
    ).toEqual(["inserted"]);
  });

  it("tidies more copies than one page holds, pressures whole", async () => {
    const start = Date.parse("2020-01-01T08:00:00.000Z");
    const rows = Array.from({ length: 700 }, (_, n) => n).flatMap((n) =>
      (["BLOOD_PRESSURE_SYS", "BLOOD_PRESSURE_DIA"] as const).map((type) => ({
        userId,
        type,
        value: type === "BLOOD_PRESSURE_SYS" ? 121 : 79,
        unit: "mmHg",
        // One weight first, so a page of 1000 cuts a pressure in two.
        measuredAt: new Date(start + (n + 1) * 86_400_000),
      })),
    );
    rows.push({
      userId,
      type: "WEIGHT" as never,
      value: 74,
      unit: "kg",
      measuredAt: new Date(start),
    });
    await prisma.measurement.createMany({
      data: rows.flatMap((row, i) => [
        { ...row, source: "WITHINGS" as const, externalId: `d-${i}` },
        {
          ...row,
          source: "APPLE_HEALTH" as const,
          externalId: `a-${i}`,
          externalSourceVersion: SCALE_ORIGIN,
        },
      ]),
    });
    const { retireRelayedCopiesOfAll } =
      await import("@/lib/measurements/relayed-copies");
    await retireRelayedCopiesOfAll(userId, {
      from: new Date(start),
      to: new Date(start + 701 * 86_400_000),
    });
    expect(
      await prisma.measurement.count({
        where: { userId, source: "APPLE_HEALTH", deletedAt: null },
      }),
    ).toBe(0);
    expect(
      await prisma.measurement.count({
        where: { userId, source: "WITHINGS", deletedAt: null },
      }),
    ).toBe(1401);
  });

  it("never keeps a sample out for its app alone", async () => {
    expect(await post(weight("w-1", SCALE))).toEqual(["inserted"]);
  });
});

describe("extras the server cannot read", () => {
  it("are dropped per entry, and the readings are stored", async () => {
    expect(
      await post(
        weight("w-1", {
          sourceBundleId: "",
          deviceManufacturer: "x".repeat(121),
          deviceModel: 7,
          recordingMethod: "GUESSED",
        }),
        weight("w-2", {
          value: 75,
          startDate: "2026-06-01T09:00:00.000Z",
          endDate: "2026-06-01T09:00:00.000Z",
          sourceBundleId: "com.example.scale\u0000",
          deviceManufacturer: "Ac\u0000me\u0007",
          deviceModel: "One\n|Two",
        }),
        glucose("g-1", { glucoseMealTime: "brunch" }),
      ),
    ).toEqual(["inserted", "inserted", "inserted"]);
    expect(await rowOf("w-1")).toMatchObject({
      externalSourceVersion: "iPhone17,1",
      recordingMethod: null,
    });
    expect((await rowOf("w-2")).externalSourceVersion).toBe(
      "com.example.scale|Ac me One Two",
    );
    expect((await rowOf("g-1")).glucoseContext).toBeNull();
  });
});

describe("a gzip body", () => {
  const body = JSON.stringify({ entries: [weight("w-1", SCALE)] });
  const gzip = { "content-encoding": "gzip" };

  it("stores what the plain body would and replays the same bytes", async () => {
    const headers = { ...gzip, "idempotency-key": "batch-origin-0001" };
    const first = await send(gzipSync(body), headers);
    expect(first.status).toBe(200);
    expect((await rowOf("w-1")).externalSourceVersion).toBe(SCALE_ORIGIN);
    const again = await send(gzipSync(body), headers);
    expect(again.status).toBe(200);
    expect(again.headers.get("x-idempotent-replay")).toBe("true");
    // The same batch uncompressed is other bytes: it runs, and writes nothing twice.
    const plain = await send(body, { "idempotency-key": "batch-origin-0001" });
    expect(plain.headers.get("x-idempotent-replay")).not.toBe("true");
    expect(await prisma.measurement.count({ where: { userId } })).toBe(1);
  });

  it("refuses a body that inflates past the cap, a broken stream and another encoding", async () => {
    const bomb = gzipSync(Buffer.alloc(5 * 1024 * 1024, " "));
    for (const [payload, headers, status, code] of [
      [bomb, gzip, 413, "measurement.batch.payload_too_large"],
      ["nonsense", gzip, 400, "measurement.batch.gzip_invalid"],
      [
        body,
        { "content-encoding": "br" },
        415,
        "measurement.batch.encoding_unsupported",
      ],
      [
        " ".repeat(5 * 1024 * 1024),
        {},
        413,
        "measurement.batch.payload_too_large",
      ],
    ] as const) {
      const res = await send(payload as BodyInit, headers);
      expect(res.status).toBe(status);
      const answer = (await res.json()) as { meta?: { errorCode?: string } };
      contractExample(
        `measurements-batch-refused-${status}`,
        "response",
        answer,
      );
      expect(answer.meta?.errorCode).toBe(code);
    }
    expect(await prisma.measurement.count({ where: { userId } })).toBe(0);
  });
});
