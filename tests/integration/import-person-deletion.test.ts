/**
 * A file the person imports brings back the readings it holds that the
 * person deleted, on every import path; a sync never does (#1815,
 * `personDeletionHolds`). Against a real Postgres, for each path that writes
 * measurements from a file:
 *
 *   - the Health Connect export's single readings (the phone's sync through
 *     the same writer keeps them deleted);
 *   - the Apple Health export's single readings and its step day totals;
 *   - the record-file imports' shared writer (Gadgetbridge, FHIR vitals), for
 *     a single reading and for a derived total;
 *   - an export a folder read fetched, which is a sync and brings nothing back;
 *   - the same file uploaded again after a deletion;
 *   - the JSON import of a reading with an external id;
 *   - the measurement CSV import.
 *
 * A revived reading carries no memory of its deletion.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { HealthConnectSink } from "@/lib/import/health-connect/sink";
import { RecordFileImportTally } from "@/lib/import/file-import/tally";
import { writeImportedMeasurements } from "@/lib/import/file-import/write-measurements";
import { runCsvImport, type CsvOkRow } from "@/lib/import/csv-write";
import { importJsonMeasurements } from "@/lib/import/json/measurements";
import { newJsonImportTally } from "@/lib/import/json/tally";
import { streamParseExportXml } from "@/lib/measurements/import-apple-health-export";
import { importHealthConnectExport } from "@/lib/import/health-connect/import";
import {
  queueStagedImport,
  type StagedImportSpec,
} from "@/lib/import/staged-upload";
import { getGlobalBoss } from "@/lib/jobs/boss-instance";
import { personDeletion } from "@/lib/sync/tombstone-repost";
import { deleteWorkout } from "@/lib/workouts/delete-workout";

import { buildHealthConnectFixture } from "../fixtures/health-connect/build-fixture";
import { makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: vi.fn(() => null),
}));

const prisma = getPrismaClient();
const AT = new Date("2026-05-02T06:00:00.000Z");

beforeEach(() => truncateAllTables(prisma));

async function deleteByPerson(where: {
  userId: string;
  type: "WEIGHT" | "ACTIVITY_STEPS" | "PULSE";
}) {
  const { count } = await prisma.measurement.updateMany({
    where,
    data: personDeletion(),
  });
  expect(count).toBeGreaterThan(0);
}

async function tombstones(userId: string) {
  return prisma.measurement.findMany({
    where: { userId },
    select: {
      type: true,
      value: true,
      deletedAt: true,
      deletedByPersonAt: true,
      appleHealthDeletedAt: true,
    },
    orderBy: { measuredAt: "asc" },
  });
}

function revived(value: number) {
  return {
    value,
    deletedAt: null,
    deletedByPersonAt: null,
    appleHealthDeletedAt: null,
  };
}

describe("a file import brings back what the person deleted", () => {
  it("Health Connect export: single readings come back, the sync keeps them out", async () => {
    const user = await makeUser();
    const row = {
      type: "PULSE" as const,
      value: 61,
      measuredAt: AT,
      externalId: "hc:heart:1",
      sleepStage: null,
      deviceType: null,
    };
    const sync = new HealthConnectSink(prisma, user.id, "sync");
    const file = new HealthConnectSink(prisma, user.id, "file-import");
    const opts = { sameReadingCheck: false, hourlyPulse: false };
    await sync.writeRows([row], opts);
    await deleteByPerson({ userId: user.id, type: "PULSE" });

    expect(await sync.writeRows([row], opts)).toEqual([
      { status: "skipped", reason: "deleted_in_healthlog" },
    ]);
    expect((await tombstones(user.id))[0]!.deletedAt).not.toBeNull();

    expect(await file.writeRows([{ ...row, value: 62 }], opts)).toEqual([
      { status: "updated" },
    ]);
    expect(await tombstones(user.id)).toEqual([
      { type: "PULSE", ...revived(62) },
    ]);
  });

  it("a Health Connect export fetched from a folder leaves deletions alone", async () => {
    const user = await makeUser({ timezone: "Europe/Berlin" });
    const dbPath = join(
      mkdtempSync(join(tmpdir(), "healthlog-hc-folder-")),
      "health_connect_export.db",
    );
    buildHealthConnectFixture(dbPath, { days: 2 });
    const run = (origin: "sync" | "file-import") =>
      importHealthConnectExport({
        prisma,
        dbPath,
        userId: user.id,
        userTimezone: "Europe/Berlin",
        connectedIntegrations: [],
        origin,
      });
    await run("sync");
    await deleteByPerson({ userId: user.id, type: "WEIGHT" });
    await deleteByPerson({ userId: user.id, type: "ACTIVITY_STEPS" });
    const workout = await prisma.workout.findFirstOrThrow({
      where: { userId: user.id },
    });
    await deleteWorkout({ userId: user.id, id: workout.id, ipAddress: null });
    const live = async () => ({
      readings: await prisma.measurement.count({
        where: {
          userId: user.id,
          type: { in: ["WEIGHT", "ACTIVITY_STEPS"] },
          deletedAt: null,
        },
      }),
      workout: await prisma.workout.count({
        where: { userId: user.id, externalId: workout.externalId },
      }),
    });

    await run("sync");
    expect(await live()).toEqual({ readings: 0, workout: 0 });

    await run("file-import");
    const back = await live();
    expect(back.readings).toBeGreaterThan(1);
    expect(back.workout).toBe(1);
  });

  it("the same file uploaded again after a deletion is imported again", async () => {
    const user = await makeUser();
    const dir = mkdtempSync(join(tmpdir(), "healthlog-same-file-"));
    let jobs = 0;
    const send = vi.fn(async () => `boss-${(jobs += 1)}`);
    vi.mocked(getGlobalBoss).mockReturnValue({ send } as never);
    const spec: StagedImportSpec = {
      kind: "same_file",
      parserRevision: 1,
      queue: "same-file",
      sendOptions: {},
      payload: (job) => job,
    };
    const upload = async (of: StagedImportSpec) => {
      const filePath = join(dir, "upload.bin");
      writeFileSync(filePath, "x");
      const queued = await queueStagedImport(of, {
        userId: user.id,
        filePath,
        bytes: 1,
        sha256: "a".repeat(64),
      });
      await prisma.importJob.updateMany({
        where: { userId: user.id },
        data: { status: "done", completedAt: new Date() },
      });
      return queued.outcome;
    };
    expect(await upload(spec)).toBe("queued");
    expect(await upload(spec)).toBe("idempotent");

    await prisma.measurement.create({
      data: {
        userId: user.id,
        type: "WEIGHT",
        value: 80,
        unit: "kg",
        measuredAt: AT,
        source: "IMPORT",
        ...personDeletion(),
      },
    });
    expect(await upload({ ...spec, origin: "sync" })).toBe("idempotent");
    expect(await upload(spec)).toBe("queued");
  });

  it("Apple Health export: single readings and step totals come back", async () => {
    const user = await makeUser();
    const dir = mkdtempSync(join(tmpdir(), "healthlog-person-deletion-"));
    const xmlPath = join(dir, "export.xml");
    writeFileSync(
      xmlPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE HealthData [<!ELEMENT HealthData (Record)*>]>
<HealthData locale="en_US">
  <Record type="HKQuantityTypeIdentifierBodyMass" unit="kg" sourceName="Scale"
    startDate="2026-05-02 08:00:00 +0200" endDate="2026-05-02 08:00:00 +0200" value="80.5"/>
  <Record type="HKQuantityTypeIdentifierStepCount" unit="count" sourceName="Phone"
    startDate="2026-05-02 09:00:00 +0200" endDate="2026-05-02 09:30:00 +0200" value="4000"/>
</HealthData>`,
    );
    const run = () =>
      streamParseExportXml({
        xmlPath,
        userId: user.id,
        userTimezone: "Europe/Berlin",
        prisma,
      });
    await run();
    await deleteByPerson({ userId: user.id, type: "WEIGHT" });
    await deleteByPerson({ userId: user.id, type: "ACTIVITY_STEPS" });

    await run();
    const rows = await tombstones(user.id);
    expect(rows.find((r) => r.type === "WEIGHT")).toEqual({
      type: "WEIGHT",
      ...revived(80.5),
    });
    expect(rows.filter((r) => r.type === "ACTIVITY_STEPS")).toEqual([
      { type: "ACTIVITY_STEPS", ...revived(4000) },
    ]);
  });

  it("record-file imports: a single reading and a total come back", async () => {
    const user = await makeUser();
    const tally = () => new RecordFileImportTally("gadgetbridge");
    const pulse = {
      type: "PULSE" as const,
      value: 58,
      measuredAt: AT,
      externalId: "gb:pulse:1",
    };
    const steps = {
      type: "ACTIVITY_STEPS" as const,
      value: 3000,
      measuredAt: new Date("2026-05-02T10:00:00.000Z"),
      externalId: "gb:steps:2026-05-02",
    };
    await writeImportedMeasurements(user.id, [pulse], tally());
    await writeImportedMeasurements(user.id, [steps], tally(), {
      overwrite: "larger",
    });
    await deleteByPerson({ userId: user.id, type: "PULSE" });
    await deleteByPerson({ userId: user.id, type: "ACTIVITY_STEPS" });

    await writeImportedMeasurements(user.id, [pulse], tally());
    await writeImportedMeasurements(user.id, [steps], tally(), {
      overwrite: "larger",
    });
    expect(await tombstones(user.id)).toEqual([
      { type: "PULSE", ...revived(58) },
      { type: "ACTIVITY_STEPS", ...revived(3000) },
    ]);
  });

  it("JSON import: a reading with an external id comes back", async () => {
    const user = await makeUser();
    const reading = {
      type: "WEIGHT" as const,
      value: 79.2,
      unit: "kg",
      measuredAt: AT,
      externalId: "json-weight-1",
    };
    await importJsonMeasurements(user.id, [reading], newJsonImportTally());
    await deleteByPerson({ userId: user.id, type: "WEIGHT" });

    await importJsonMeasurements(user.id, [reading], newJsonImportTally());
    expect(await tombstones(user.id)).toEqual([
      { type: "WEIGHT", ...revived(79.2) },
    ]);
  });

  it("JSON import: a reading without an external id comes back, a live one is a repeat", async () => {
    const user = await makeUser();
    const reading = {
      type: "WEIGHT" as const,
      value: 79.2,
      unit: "kg",
      measuredAt: AT,
    };
    const run = async () => {
      const tally = newJsonImportTally();
      await importJsonMeasurements(user.id, [reading], tally);
      return tally.stats;
    };
    expect(await run()).toMatchObject({ measurements: 1, skipped: 0 });
    expect(await run()).toMatchObject({ measurements: 0, skipped: 1 });
    await deleteByPerson({ userId: user.id, type: "WEIGHT" });
    expect(await run()).toMatchObject({ measurements: 1, skipped: 0 });
    expect(await tombstones(user.id)).toEqual([
      { type: "WEIGHT", ...revived(79.2) },
    ]);
  });

  it.each([
    ["with", "csv-weight-1"],
    ["without", undefined],
  ])(
    "measurement CSV: a reading %s an external id comes back",
    async (_, id) => {
      const user = await makeUser();
      const ok: CsvOkRow = {
        line: 2,
        status: "ok",
        row: {
          type: "WEIGHT",
          value: 78.4,
          unit: "kg",
          measuredAt: AT,
          ...(id ? { externalId: id } : {}),
        },
      };
      const run = () =>
        runCsvImport({
          userId: user.id,
          rows: [ok],
          okRows: [ok],
          dryRun: false,
          ipAddress: null,
        });
      await run();
      await deleteByPerson({ userId: user.id, type: "WEIGHT" });
      const version = () =>
        prisma.measurement
          .findFirstOrThrow({ where: { userId: user.id } })
          .then((row) => row.syncVersion);
      const deletedVersion = await version();

      await run();
      expect(await tombstones(user.id)).toEqual([
        { type: "WEIGHT", ...revived(78.4) },
      ]);
      // The phone compares versions: at the same one it keeps the deletion.
      expect(await version()).toBe(deletedVersion + 1);
    },
  );

  it("measurement CSV: a line leaves a deleted sleep stage at its instant deleted", async () => {
    const user = await makeUser();
    await prisma.measurement.create({
      data: {
        userId: user.id,
        type: "SLEEP_DURATION",
        source: "IMPORT",
        value: 60,
        unit: "minutes",
        measuredAt: AT,
        sleepStage: "REM",
        ...personDeletion(),
      },
    });
    const ok: CsvOkRow = {
      line: 2,
      status: "ok",
      row: {
        type: "SLEEP_DURATION",
        value: 420,
        unit: "minutes",
        measuredAt: AT,
      },
    };
    const result = await runCsvImport({
      userId: user.id,
      rows: [ok],
      okRows: [ok],
      dryRun: false,
      ipAddress: null,
    });
    expect(result).toMatchObject({ inserted: 0, updated: 0, skipped: 1 });
    expect((await tombstones(user.id))[0]).toMatchObject({ value: 60 });
    expect((await tombstones(user.id))[0]!.deletedAt).not.toBeNull();
  });
});
