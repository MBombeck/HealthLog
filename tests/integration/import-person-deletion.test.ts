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
import { personDeletion } from "@/lib/sync/tombstone-repost";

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

  it("measurement CSV: a reading with an external id comes back", async () => {
    const user = await makeUser();
    const ok: CsvOkRow = {
      line: 2,
      status: "ok",
      row: {
        type: "WEIGHT",
        value: 78.4,
        unit: "kg",
        measuredAt: AT,
        externalId: "csv-weight-1",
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

    await run();
    expect(await tombstones(user.id)).toEqual([
      { type: "WEIGHT", ...revived(78.4) },
    ]);
  });
});
