/**
 * HealthLog's own FHIR files on their way back through the FHIR import,
 * against a real Postgres: two files of one account from different days, and
 * the files of two accounts, all read into a third.
 *
 * Nothing in a later file may be taken for something an earlier one brought
 * only because both stand at the same place in their lists, and nothing that
 * both files carry may be written twice.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/jobs/reminder-satisfy", () => ({
  enqueueReminderSatisfy: vi.fn(async () => {}),
}));
vi.mock("@/lib/emergency-card/wallet-pass/queues", () => ({
  enqueueWalletRefresh: vi.fn(async () => undefined),
}));

// The importer as it was up to 1.50.3: a place in the list was an id.
const importer = vi.hoisted(() => ({ byPlace: false }));
vi.mock("@/lib/import/fhir-bundle/own-export", async (original) => {
  const real =
    await original<typeof import("@/lib/import/fhir-bundle/own-export")>();
  return {
    ...real,
    isListPosition: (...args: Parameters<typeof real.isListPosition>) =>
      !importer.byPlace && real.isListPosition(...args),
  };
});

import { POST as EXPORT } from "@/app/api/export/health-record/route";
import type { User } from "@/generated/prisma/client";

import { callRoute } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const DAY_MS = 24 * 60 * 60 * 1000;
const LEAVES = [
  "WEIGHT",
  "BODY_MASS_INDEX",
  "BLOOD_PRESSURE_SYS",
  "BLOOD_PRESSURE_DIA",
  "LAB_RESULTS",
  "MEDICATION_LIST",
  "ILLNESS_EPISODES",
];

const cleanup: string[] = [];
afterEach(() => {
  for (const dir of cleanup.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

beforeEach(async () => {
  importer.byPlace = false;
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
});

const daysAgo = (n: number) => {
  const at = new Date(Date.now() - n * DAY_MS);
  at.setUTCHours(7, 15, 0, 0);
  return at;
};

const account = () =>
  makeUser({
    timezone: "Europe/Berlin",
    modulePreferencesJson: { illness: true, labs: true, medications: true },
  });

const addWeight = (user: User, ago: number, value: number) =>
  prisma.measurement.create({
    data: {
      userId: user.id,
      type: "WEIGHT",
      value,
      unit: "kg",
      source: "MANUAL",
      measuredAt: daysAgo(ago),
    },
  });
const addLab = (user: User, ago: number, analyte: string, value: number) =>
  prisma.labResult.create({
    data: {
      userId: user.id,
      analyte,
      value,
      unit: "mg/dL",
      takenAt: daysAgo(ago),
    },
  });
const addMedication = (user: User, name: string, dose: string) =>
  prisma.medication.create({ data: { userId: user.id, name, dose } });
const addIllness = (user: User, label: string, ago: number) =>
  prisma.illnessEpisode.create({
    data: {
      userId: user.id,
      label,
      type: "INFECTION",
      lifecycle: "ACUTE",
      onsetAt: daysAgo(ago),
    },
  });

interface FhirFile {
  entry: Array<{
    fullUrl?: string;
    resource: { resourceType: string; id: string } & Record<string, unknown>;
  }>;
}

function withoutAddresses(file: FhirFile): FhirFile {
  return { ...file, entry: file.entry.map(({ resource }) => ({ resource })) };
}

async function exportFile(user: User): Promise<FhirFile> {
  const res = await callRoute(EXPORT, {
    method: "POST",
    route: "/api/export/health-record",
    auth: await makeSession(user),
    body: { format: "fhir", selection: { v: 2, leaves: LEAVES } },
  });
  expect(res.status).toBe(200);
  return res.body as FhirFile;
}

async function importFile(userId: string, bundle: FhirFile) {
  const dir = mkdtempSync(join(tmpdir(), "fhir-own-"));
  cleanup.push(dir);
  const uploadPath = join(dir, "upload.bin");
  writeFileSync(uploadPath, JSON.stringify(bundle));
  const job = await prisma.importJob.create({
    data: { userId, kind: "fhir_bundle", status: "queued", uploadBytes: 1 },
  });
  const { runRecordFileImport } =
    await import("@/lib/jobs/record-file-import-worker");
  await runRecordFileImport({
    kind: "fhir_bundle",
    userId,
    importJobId: job.id,
    uploadPath,
  });
  const done = await prisma.importJob.findUniqueOrThrow({
    where: { id: job.id },
  });
  expect(done.status).toBe("done");
  return done.result as {
    imported: number;
    duplicates: number;
    lines: Array<{ key: string; imported: number; duplicates: number }>;
  };
}

/** What the account holds, by what each record says. */
async function held(userId: string) {
  const where = { userId };
  const [weights, labs, medications, illnesses, visits] = await Promise.all([
    prisma.measurement.findMany({ where: { ...where, deletedAt: null } }),
    prisma.labResult.findMany({ where: { ...where, deletedAt: null } }),
    prisma.medication.findMany({ where }),
    prisma.illnessEpisode.findMany({ where: { ...where, deletedAt: null } }),
    prisma.encounter.findMany({ where: { ...where, deletedAt: null } }),
  ]);
  return {
    weights: weights.map((r) => r.value).sort(),
    labs: labs.map((r) => `${r.analyte} ${r.value}`).sort(),
    medications: medications.map((r) => `${r.name} ${r.dose}`).sort(),
    illnesses: illnesses.map((r) => r.label).sort(),
    visits: visits.length,
  };
}

describe("HealthLog's own FHIR files, imported one after the other", () => {
  it("brings in what a later file of the same account adds, and nothing twice", async () => {
    const source = await account();
    await addWeight(source, 20, 81);
    await addLab(source, 20, "Ferritin", 40);
    await addMedication(source, "Metformin", "500 mg");
    await addIllness(source, "Influenza", 20);
    const first = await exportFile(source);

    await addWeight(source, 2, 79.5);
    await addLab(source, 2, "Cholesterol", 180);
    await addMedication(source, "Aspirin", "100 mg");
    await addIllness(source, "Sinusitis", 40);
    const second = await exportFile(source);

    const target = await account();
    await importFile(target.id, first);
    const result = await importFile(target.id, second);
    expect(result).toMatchObject({ imported: 5, duplicates: 4 });
    expect(await held(target.id)).toEqual({
      weights: [79.5, 81],
      labs: ["Cholesterol 180", "Ferritin 40"],
      medications: ["Aspirin 100 mg", "Metformin 500 mg"],
      illnesses: ["Influenza", "Sinusitis"],
      visits: 2,
    });

    const again = await importFile(target.id, second);
    expect(again.imported).toBe(0);
  });

  it("brings in both files of two accounts", async () => {
    const one = await account();
    await addWeight(one, 20, 81);
    await addLab(one, 20, "Ferritin", 40);
    await addMedication(one, "Metformin", "500 mg");
    await addIllness(one, "Influenza", 20);
    const other = await account();
    await addWeight(other, 11, 64);
    await addLab(other, 11, "Cholesterol", 180);
    await addMedication(other, "Aspirin", "100 mg");
    await addIllness(other, "Sinusitis", 11);

    const target = await account();
    await importFile(target.id, await exportFile(one));
    const result = await importFile(target.id, await exportFile(other));
    expect(result).toMatchObject({ imported: 5, duplicates: 0 });
    expect(await held(target.id)).toEqual({
      weights: [64, 81],
      labs: ["Cholesterol 180", "Ferritin 40"],
      medications: ["Aspirin 100 mg", "Metformin 500 mg"],
      illnesses: ["Influenza", "Sinusitis"],
      visits: 2,
    });
  });

  it.each([
    ["1.49.1 to 1.50.3", (file: FhirFile) => file],
    // 1.49.0 keyed an entry on its Bundle, and our file names none: the key
    // an entry without an address still gets.
    ["1.49.0", withoutAddresses],
  ])(
    "doubles nothing that %s stored, and brings what it dropped",
    async (_, asRead) => {
      const source = await account();
      await addWeight(source, 20, 81);
      await addLab(source, 20, "Ferritin", 40);
      await addMedication(source, "Metformin", "500 mg");
      await addIllness(source, "Influenza", 20);
      const first = await exportFile(source);
      await addWeight(source, 2, 79.5);
      await addLab(source, 2, "Cholesterol", 180);
      await addMedication(source, "Aspirin", "100 mg");
      await addIllness(source, "Sinusitis", 40);
      const second = await exportFile(source);

      const target = await account();
      importer.byPlace = true;
      await importFile(target.id, asRead(first));
      const before = await held(target.id);
      expect(before).toEqual({
        weights: [81],
        labs: ["Ferritin 40"],
        medications: ["Metformin 500 mg"],
        illnesses: ["Influenza"],
        visits: 1,
      });

      importer.byPlace = false;
      expect((await importFile(target.id, first)).imported).toBe(0);
      expect(await held(target.id)).toEqual(before);

      expect(await importFile(target.id, second)).toMatchObject({
        imported: 5,
      });
      const all = {
        weights: [79.5, 81],
        labs: ["Cholesterol 180", "Ferritin 40"],
        medications: ["Aspirin 100 mg", "Metformin 500 mg"],
        illnesses: ["Influenza", "Sinusitis"],
        visits: 2,
      };
      expect(await held(target.id)).toEqual(all);
      for (const file of [first, second]) {
        expect((await importFile(target.id, file)).imported).toBe(0);
      }
      expect(await held(target.id)).toEqual(all);
    },
  );

  it("keeps a deleted illness deleted, and a second strength of a medicine apart", async () => {
    const source = await account();
    await addMedication(source, "Levothyroxine", "50 µg");
    await addMedication(source, "Levothyroxine", "75 µg");
    await addIllness(source, "Influenza", 20);
    const file = await exportFile(source);
    const target = await account();
    await importFile(target.id, file);
    expect((await held(target.id)).medications).toEqual([
      "Levothyroxine 50 µg",
      "Levothyroxine 75 µg",
    ]);
    await prisma.illnessEpisode.updateMany({
      where: { userId: target.id },
      data: { deletedAt: new Date() },
    });
    expect((await importFile(target.id, file)).imported).toBe(0);
    expect((await held(target.id)).illnesses).toEqual([]);
  });

  it("takes a reading, and not the BMI HealthLog computed for the period", async () => {
    const source = await account();
    await prisma.user.update({
      where: { id: source.id },
      data: { heightCm: 180 },
    });
    await addWeight(source, 20, 81);
    for (const [type, value] of [
      ["BLOOD_PRESSURE_SYS", 128],
      ["BLOOD_PRESSURE_DIA", 82],
    ] as const) {
      await prisma.measurement.create({
        data: {
          userId: source.id,
          type,
          value,
          unit: "mmHg",
          source: "MANUAL",
          measuredAt: daysAgo(3),
        },
      });
    }
    const file = await exportFile(source);
    expect(JSON.stringify(file)).toContain("39156-5");

    const target = await account();
    await importFile(target.id, file);
    const rows = await prisma.measurement.findMany({
      where: { userId: target.id },
      orderBy: { value: "asc" },
    });
    expect(rows.map((r) => [r.type, r.value])).toEqual([
      ["WEIGHT", 81],
      ["BLOOD_PRESSURE_DIA", 82],
      ["BLOOD_PRESSURE_SYS", 128],
    ]);
  });

  it.each([
    ["at a server", "https://portal.example/fhir/MedicationStatement/med-1"],
    [
      "at a server with HealthLog's path",
      "https://portal.example/api/fhir/MedicationStatement/med-1",
    ],
    ["in a file", "urn:uuid:6f1c1c1e-0d7c-4b53-9d0b-3b1f0f6a2a11"],
  ])(
    "leaves another program's numbered ids %s to that program",
    async (_, fullUrl) => {
      const portal = (name: string): FhirFile => ({
        ...{ resourceType: "Bundle", type: "collection" },
        entry: [
          {
            fullUrl,
            resource: {
              resourceType: "MedicationStatement",
              id: "med-1",
              status: "active",
              medicationCodeableConcept: { text: name },
            },
          },
        ],
      });
      const target = await account();
      await importFile(target.id, portal("Ramipril"));
      // The same record under a corrected name.
      expect(await importFile(target.id, portal("Ramipril 5"))).toMatchObject({
        imported: 0,
        duplicates: 1,
      });
    },
  );
});
