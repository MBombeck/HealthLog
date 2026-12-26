/**
 * Importing a file again does not double what an earlier version stored on
 * the second pass of a repeated hour.
 *
 * East of UTC a time without an offset in the hour the autumn change repeats
 * was read as the second of its two instants, and is read as the first now:
 * the same file names an instant an hour earlier than the stored row. Each
 * case imports, moves what landed onto the second instant (what the earlier
 * version wrote), and imports again.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { mapSleepSessionDetailed } from "@/lib/google-health/mappers";
import {
  replaceStaleGoogleHealthSleep,
  upsertGoogleHealthMeasurements,
} from "@/lib/google-health/sync-core";
import { textToStream } from "@/lib/import/csv-stream";
import { importDaylioCsv } from "@/lib/import/daylio-csv";
import { resourceKey } from "@/lib/import/fhir-bundle/records";
import { RecordFileImportTally } from "@/lib/import/file-import/tally";
import { writeImportedMeasurements } from "@/lib/import/file-import/write-measurements";
import { importLabsCsv } from "@/lib/import/labs-csv";
import { importOpenscaleCsv } from "@/lib/import/openscale-csv";
import { runRecordFileImport } from "@/lib/jobs/record-file-import-worker";
import { canonicalHourlyTimestamp } from "@/lib/measurements/consolidation-tz";
import {
  daylioCsvFormSchema,
  daylioCsvQuerySchema,
  labsCsvQuerySchema,
  openscaleCsvQuerySchema,
} from "@/lib/validations/record-import";

import { makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: vi.fn(() => null),
}));
vi.mock("@/lib/jobs/reminder-satisfy", () => ({
  enqueueReminderSatisfy: vi.fn(async () => {}),
}));

const prisma = getPrismaClient();
const TZ = "Europe/Berlin";
const FIRST = new Date("2026-10-25T00:30:00.000Z");
const SECOND = new Date("2026-10-25T01:30:00.000Z");
const NOW = new Date("2026-12-01T12:00:00.000Z");

const dirs: string[] = [];
beforeEach(async () => {
  await truncateAllTables(prisma);
});
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

const stream = (text: string) => ({
  stream: textToStream(text, 64),
  maxBytes: 1_000_000,
  tz: TZ,
  now: NOW,
});

describe("importing again across the change to the first pass", () => {
  it("an openScale export", async () => {
    const user = await makeUser({ timezone: TZ });
    const run = () =>
      importOpenscaleCsv({
        userId: user.id,
        ...stream("DATE,TIME,BCM,WEIGHT\n2026-10-25,02:30,,80.5\n"),
        query: openscaleCsvQuerySchema.parse({ dryRun: "0" }),
      });
    expect(await run()).toMatchObject({ inserted: 1 });
    const where = { userId: user.id };
    expect(
      (await prisma.measurement.findFirstOrThrow({ where })).measuredAt,
    ).toEqual(FIRST);
    await prisma.measurement.updateMany({
      where,
      data: { measuredAt: SECOND },
    });
    expect(await run()).toMatchObject({ inserted: 0, duplicates: 1 });
    expect(await prisma.measurement.count({ where })).toBe(1);
  });

  it("a Daylio export", async () => {
    const user = await makeUser({ timezone: TZ });
    const run = () =>
      importDaylioCsv({
        userId: user.id,
        ...stream(
          "full_date,date,weekday,time,mood,activities,note_title,note\n" +
            "2026-10-25,October 25,Sunday,02:30,good,,,\n",
        ),
        query: {
          ...daylioCsvQuerySchema.parse({ dryRun: "0" }),
          ...daylioCsvFormSchema.parse({}),
        },
      });
    expect(await run()).toMatchObject({ inserted: 1 });
    const where = { userId: user.id };
    await prisma.moodEntry.updateMany({
      where,
      data: { moodLoggedAt: SECOND },
    });
    expect(await run()).toMatchObject({ inserted: 0, duplicates: 1 });
    expect(await prisma.moodEntry.count({ where })).toBe(1);
  });

  it("a lab CSV", async () => {
    const user = await makeUser({ timezone: TZ });
    const run = () =>
      importLabsCsv({
        userId: user.id,
        ...stream("date,name,value,unit\n2026-10-25 02:30,Glucose,99,mg/dL\n"),
        query: labsCsvQuerySchema.parse({
          dryRun: "0",
          date: "0",
          analyte: "1",
          value: "2",
          unit: "3",
          dateOrder: "iso",
          decimal: "dot",
        }),
      });
    expect(await run()).toMatchObject({ inserted: 1 });
    const where = { userId: user.id };
    await prisma.labResult.updateMany({ where, data: { takenAt: SECOND } });
    expect(await run()).toMatchObject({ inserted: 0, duplicates: 1 });
    expect(await prisma.labResult.count({ where })).toBe(1);
  });

  it("an hourly mean moves in place", async () => {
    const user = await makeUser({ timezone: TZ });
    const externalId = "gb:pulse:2026-10-25T02";
    const where = { userId: user.id };
    const run = (value: number) =>
      writeImportedMeasurements(
        user.id,
        [
          {
            type: "PULSE",
            value,
            measuredAt: canonicalHourlyTimestamp("2026-10-25", 2, TZ),
            externalId,
          },
        ],
        new RecordFileImportTally("gadgetbridge"),
        { overwrite: true },
      );
    await run(60);
    await prisma.measurement.updateMany({
      where,
      data: { measuredAt: SECOND },
    });
    await run(61);
    const rows = await prisma.measurement.findMany({ where });
    expect(rows.map((r) => [r.value, r.measuredAt])).toEqual([[61, FIRST]]);
  });

  it("a FHIR Bundle whose resources carry no id and no offset", async () => {
    const user = await makeUser({ timezone: TZ });
    const time = "2026-10-25T02:30:00";
    const resources = [
      {
        resourceType: "Condition",
        code: { text: "Migraine" },
        onsetDateTime: time,
      },
      {
        resourceType: "Encounter",
        status: "finished",
        class: { code: "EMER" },
        period: { start: time },
        reasonCode: [{ text: "Migraine" }],
      },
      {
        resourceType: "MedicationStatement",
        status: "active",
        medicationCodeableConcept: { text: "Sumatriptan" },
        effectivePeriod: { start: time },
      },
      {
        resourceType: "Observation",
        status: "final",
        category: [{ coding: [{ code: "vital-signs" }] }],
        code: { coding: [{ system: "http://loinc.org", code: "29463-7" }] },
        effectiveDateTime: time,
        valueQuantity: { value: 70.5, code: "kg" },
      },
    ];
    const run = async () => {
      const dir = mkdtempSync(join(tmpdir(), "doubled-hour-"));
      dirs.push(dir);
      const path = join(dir, "upload.bin");
      writeFileSync(
        path,
        JSON.stringify({
          resourceType: "Bundle",
          id: "export",
          type: "collection",
          entry: resources.map((resource) => ({ resource })),
        }),
      );
      const job = await prisma.importJob.create({
        data: {
          userId: user.id,
          kind: "fhir_bundle",
          status: "queued",
          uploadBytes: 1,
        },
      });
      await runRecordFileImport({
        kind: "fhir_bundle",
        userId: user.id,
        importJobId: job.id,
        uploadPath: path,
      });
      return (
        await prisma.importJob.findUniqueOrThrow({ where: { id: job.id } })
      ).result;
    };
    expect(await run()).toMatchObject({ imported: 4 });

    const where = { userId: user.id };
    await prisma.illnessEpisode.updateMany({
      where,
      data: { onsetAt: SECOND },
    });
    await prisma.encounter.updateMany({ where, data: { occurredAt: SECOND } });
    await prisma.measurement.updateMany({
      where,
      data: { measuredAt: SECOND },
    });
    // The ledger keys of a resource without an id hold the instant.
    const keys = {
      Condition: `Migraine|${SECOND.toISOString()}`,
      Encounter: `${SECOND.toISOString()}|Migraine`,
      MedicationStatement: `Sumatriptan|${SECOND.toISOString()}`,
    };
    for (const [resourceType, fallback] of Object.entries(keys)) {
      const moved = await prisma.fhirImportedResource.updateMany({
        where: { ...where, resourceType },
        data: {
          resourceKey: resourceKey("bundle:export", resourceType, {}, fallback),
        },
      });
      expect(moved.count).toBe(1);
    }

    expect(await run()).toMatchObject({ imported: 0, duplicates: 4 });
    expect(await prisma.illnessEpisode.count({ where })).toBe(1);
    expect(await prisma.encounter.count({ where })).toBe(1);
    expect(await prisma.medication.count({ where })).toBe(1);
    expect(await prisma.measurement.count({ where })).toBe(1);
  });

  it("a Google sleep session that ends in the repeated hour", async () => {
    const user = await makeUser({ timezone: TZ });
    const session = mapSleepSessionDetailed(
      {
        name: "users/me/dataTypes/sleep/dataPoints/night",
        sleep: {
          stages: [
            {
              type: "LIGHT",
              startTime: "2026-10-24T23:00:00",
              endTime: "2026-10-25T02:10:00",
            },
            {
              type: "DEEP",
              startTime: "2026-10-25T02:10:00",
              endTime: "2026-10-25T02:30:00",
            },
          ],
        },
      },
      TZ,
    );
    const readings = session.rows.map((m) => ({
      type: m.type,
      value: m.value,
      unit: m.unit,
      measuredAt: m.measuredAt,
      externalId: m.fieldTag,
      sleepStage: m.sleepStage ?? null,
    }));
    const hourLater = (d: Date) => new Date(d.getTime() + 3_600_000);
    // What the earlier version stored: both ends, and the start in the second
    // segment's key, on the second pass.
    await upsertGoogleHealthMeasurements(
      user.id,
      readings.map((r) => ({
        ...r,
        measuredAt: hourLater(r.measuredAt),
        externalId: r.externalId.replace(
          "2026-10-25T00:10:00.000Z",
          "2026-10-25T01:10:00.000Z",
        ),
      })),
    );
    await replaceStaleGoogleHealthSleep(user.id, [
      {
        windowStart: session.windowStart,
        windowEnd: session.windowEnd,
        keepIds: readings.map((r) => r.externalId),
      },
    ]);
    await upsertGoogleHealthMeasurements(user.id, readings);
    const rows = await prisma.measurement.findMany({
      where: { userId: user.id, deletedAt: null },
      orderBy: { measuredAt: "asc" },
    });
    expect(rows.map((r) => [r.value, r.measuredAt.toISOString()])).toEqual([
      [190, "2026-10-25T00:10:00.000Z"],
      [20, "2026-10-25T00:30:00.000Z"],
    ]);
  });
});
