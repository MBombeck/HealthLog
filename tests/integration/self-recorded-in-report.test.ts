/**
 * What a person records themselves in the doctor's report, against Postgres:
 * their own symptoms with severity, and the ECGs their device made.
 *
 * The report is read by people who are not the owner, so the cases here are
 * mostly refusals: a leaf that was not chosen, a module that is off, a share
 * that covers a section only. All data invented.
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { User } from "@/generated/prisma/client";
import { POST as exportRecord } from "@/app/api/export/health-record/route";
import { encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import { collectDoctorReportData } from "@/lib/doctor-report-data";
import { buildFhirDocumentBundle } from "@/lib/fhir/build-bundle";
import { selectionFromLeaves } from "@/lib/report-selection/selection";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeGrant, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const DAY_MS = 86_400_000;
const SYMPTOM = "Morning headache";

function lastDays(days: number) {
  const end = new Date();
  return { start: new Date(end.getTime() - days * DAY_MS), end, days };
}

/** Three entries of one symptom on two days, one of them with a note. */
async function seedSymptom(user: Pick<User, "id">) {
  const definition = await prisma.symptomDefinition.create({
    data: { userId: user.id, labelEncrypted: encryptToBytes(SYMPTOM) },
  });
  const noon = new Date(Date.now() - 4 * DAY_MS);
  noon.setUTCHours(11, 0, 0, 0);
  for (const [offset, intensity] of [
    [0, 3],
    [60 * 60_000, 7],
    [DAY_MS, 5],
  ]) {
    await prisma.symptomEvent.create({
      data: {
        userId: user.id,
        definitionId: definition.id,
        occurredAt: new Date(noon.getTime() + offset),
        intensity,
        noteEncrypted: encryptToBytes("Only for me"),
      },
    });
  }
}

/** The FHIR document a caller gets for `leaves`. */
async function exported(auth: RouteAuth, leaves: string[]) {
  const res = await callRoute(exportRecord, {
    method: "POST",
    route: "/api/export/health-record",
    auth,
    body: {
      format: "fhir",
      range: { days: 90 },
      selection: { v: 2, leaves },
    },
    contract: { skip: "the answer is a FHIR document, not the envelope" },
  });
  return { status: res.status, text: JSON.stringify(res.body) };
}

/** One recording a day, the newest today; the first reads irregular. */
async function seedEcgs(user: Pick<User, "id">, count: number) {
  await prisma.ecgRecording.createMany({
    data: Array.from({ length: count }, (_, i) => ({
      userId: user.id,
      source: "APPLE_HEALTH" as const,
      externalRecordingId: `ecg-${i}`,
      recordedAt: new Date(Date.now() - (i + 0.5) * DAY_MS),
      waveformEncrypted: Buffer.from([0]),
      samplingFrequency: 512,
      sampleCount: 0,
      averageHeartRate: 60,
      rhythmClassification: i === 0 ? ("IRREGULAR" as const) : null,
    })),
  });
}

beforeEach(async () => {
  await truncateAllTables(prisma);
});

describe("own symptoms in the report", () => {
  it("counts entries, days and severity, and leaves the note out", async () => {
    const owner = await makeUser({ timezone: "Europe/Berlin" });
    await seedSymptom(owner);
    const data = await collectDoctorReportData(
      owner.id,
      lastDays(30),
      selectionFromLeaves(["SYMPTOMS"]),
    );
    expect(data.symptoms).toMatchObject([
      { label: SYMPTOM, count: 3, days: 2, avgIntensity: 5, maxIntensity: 7 },
    ]);
    const bundle = JSON.stringify(
      buildFhirDocumentBundle(data, { insuranceNumber: null }),
    );
    expect(bundle).toContain(SYMPTOM);
    expect(bundle).not.toContain("Only for me");
  });

  it("stays out while it is not chosen or the journal is off", async () => {
    const owner = await makeUser();
    await seedSymptom(owner);
    const read = (leaves: Parameters<typeof selectionFromLeaves>[0]) =>
      collectDoctorReportData(
        owner.id,
        lastDays(30),
        selectionFromLeaves(leaves),
      );
    expect((await read(["ILLNESS_EPISODES", "WEIGHT"])).symptoms).toBeFalsy();
    await prisma.user.update({
      where: { id: owner.id },
      data: { modulePreferencesJson: { illness: false } },
    });
    expect((await read(["SYMPTOMS"])).symptoms).toBeFalsy();
  });

  it("reaches a whole-record manager and nobody with less", async () => {
    const owner = await makeUser();
    await seedSymptom(owner);
    const leaves = ["PATIENT_IDENTITY", "SYMPTOMS"];

    const as = async (grant: Parameters<typeof makeGrant>[2]) => {
      const delegate = await makeUser();
      await makeGrant(owner, delegate, grant);
      const auth = await makeSession(delegate);
      // Before the switch it is the delegate's own, empty record.
      expect((await exported(auth, leaves)).text).not.toContain(SYMPTOM);
      await switchSessionTo(auth.sessionId, owner.id);
      return exported(auth, leaves);
    };

    const manager = await as({ access: "MANAGE" });
    expect(manager.status).toBe(200);
    expect(manager.text).toContain(SYMPTOM);
    for (const less of [
      { access: "READ" as const },
      { access: "MANAGE" as const, scopeJson: ["illness"] },
      { access: "MANAGE" as const, scopeJson: ["medications"] },
    ]) {
      const refused = await as(less);
      expect(refused.status).toBe(403);
      expect(refused.text).not.toContain(SYMPTOM);
    }
  });
});

describe("ECG recordings in the report", () => {
  const ecgOf = async (
    owner: User,
    days: number,
    leaves = ["ECG_RECORDINGS"],
  ) =>
    (
      await collectDoctorReportData(
        owner.id,
        lastDays(days),
        selectionFromLeaves(leaves as never),
      )
    ).ecg;

  it("lists the device's own results, newest first, and names a cut", async () => {
    const owner = await makeUser();
    await seedEcgs(owner, 60);
    const month = await ecgOf(owner, 10);
    expect(month?.recordings).toHaveLength(10);
    expect(month?.recordings[0]).toMatchObject({
      result: "IRREGULAR",
      averageHeartRate: 60,
    });
    expect(month?.recordings[1].result).toBeNull();
    expect(month?.truncation).toBeNull();
    expect((await ecgOf(owner, 90))?.truncation).toEqual({
      total: 60,
      included: 50,
    });
  });

  it("stands beside the imaging exams in one order, newest first", async () => {
    const owner = await makeUser();
    await prisma.imagingExam.createMany({
      data: ["2025-03-04", "2026-05-06", "2024-01-02"].map((day) => ({
        userId: owner.id,
        modality: "X_RAY" as const,
        performedAt: new Date(`${day}T00:00:00.000Z`),
      })),
    });
    const { imagingExams } = await collectDoctorReportData(
      owner.id,
      lastDays(30),
      selectionFromLeaves(["IMAGING_EXAMS"]),
    );
    expect(imagingExams?.map((exam) => exam.performedAt.slice(0, 4))).toEqual([
      "2026",
      "2025",
      "2024",
    ]);
  });

  it("stays out while it is not chosen", async () => {
    const owner = await makeUser();
    await seedEcgs(owner, 1);
    expect(await ecgOf(owner, 30, ["PULSE", "IMAGING_EXAMS"])).toBeFalsy();
  });
});
