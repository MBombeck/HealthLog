/**
 * A restore over a live account keeps what no copy holds.
 *
 * Deleting a workout takes its GPS route and sample series along, deleting a
 * document takes it off every share link, and the copy brings neither back.
 * Until 1.51.0 every restore lost them and reported success. Each case here
 * runs the real restore of a real stored copy and compares whole rows.
 */
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import type { Job } from "pg-boss";

import { encrypt, encryptBytes } from "@/lib/crypto";
import { RESTORE_STEPS, type RestoreStep } from "@/lib/export/backup-domains";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { restoreBackup } from "@/lib/export/restore-backup";
import { KEPT_THROUGH_RESTORE } from "@/lib/export/restore-set-aside";
import { STORED_BACKUP_SELECT } from "@/lib/export/stored-backup";
import type { DataBackupPayload } from "@/lib/jobs/data-backup-policy";
import { handleDataBackup } from "@/lib/jobs/reminder/backup-handlers";

import { makeMedication, makeUser, makeWorkout } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
});

/** Every table the restore has to keep, whole rows, in a fixed order. */
async function keptRows() {
  const out: Record<string, unknown> = {};
  for (const { table } of Object.values(KEPT_THROUGH_RESTORE)) {
    out[table] = (
      await getPrismaClient().$queryRawUnsafe<Array<{ row: unknown }>>(
        `SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY to_jsonb(t)::text`,
      )
    ).map(({ row }) => row);
  }
  return out;
}

/** A workout with its route, series and written paragraph. */
async function trackedWorkout(userId: string, key: string) {
  const prisma = getPrismaClient();
  const workout = await makeWorkout(
    { id: userId },
    {
      source: "APPLE_HEALTH",
      externalId: key,
      totalDistanceM: 5012.3456789,
      avgHeartRate: 141,
      heartRateZones: { zones: [1, 2, 3] },
    },
  );
  await prisma.workoutRoute.create({
    data: {
      workoutId: workout.id,
      // Sealed under a key this server does not hold: never opened here.
      geometryEncrypted: new Uint8Array(Buffer.from(`retired-key:${key}`)),
      sampleTimestamps: ["2026-03-02T17:00:00Z"],
    },
  });
  await prisma.workoutSamples.create({
    data: {
      workoutId: workout.id,
      samples: Array.from({ length: 3000 }, (_, i) => ({ t: i, hr: 120 })),
      sampleCount: 3000,
    },
  });
  await prisma.workoutInsight.create({
    data: {
      userId,
      workoutId: workout.id,
      paragraphEncrypted: new Uint8Array(Buffer.from("paragraph")),
      inputHash: "h",
      promptVersion: "1",
      locale: "en",
      generatedAt: new Date("2026-03-02T18:00:00Z"),
    },
  });
  await prisma.workoutInsightGenerationClaim.create({
    data: {
      userId,
      workoutId: workout.id,
      localDate: "2026-03-02",
      completedAt: new Date("2026-03-02T18:00:00Z"),
    },
  });
  return workout;
}

async function sharedDocument(userId: string) {
  const prisma = getPrismaClient();
  const document = await prisma.inboundDocument.create({
    data: {
      userId,
      kind: "OTHER",
      mimeType: "application/pdf",
      byteSize: 3,
      contentEncrypted: new Uint8Array(encryptBytes(Buffer.from("pdf"))),
      contentCodec: "bytes-v1",
      contentSha256: randomUUID().replaceAll("-", "").padEnd(64, "0"),
      status: "STORED",
    },
  });
  const link = await prisma.clinicianShareLink.create({
    data: {
      userId,
      tokenHash: `hash-${document.id}`,
      label: "Practice",
      rangeStart: new Date("2026-01-01T00:00:00Z"),
      sectionsJson: { v: 2, leaves: [] },
      expiresAt: new Date("2099-01-01T00:00:00Z"),
      documents: { create: { documentId: document.id } },
    },
  });
  return { document, link };
}

/** An account holding a row in every table the restore has to keep. */
async function liveAccount() {
  const prisma = getPrismaClient();
  const user = await makeUser();
  const workout = await trackedWorkout(user.id, "run-1");
  const { document } = await sharedDocument(user.id);
  const medication = await makeMedication(user);
  await prisma.medication.update({
    where: { id: medication.id },
    data: { snoozedUntil: new Date("2099-01-01T00:00:00Z") },
  });
  await prisma.medicationSnooze.create({
    data: { medicationId: medication.id, snoozedAt: new Date("2026-03-02") },
  });
  await prisma.medicationDoseChangeTombstone.create({
    data: { medicationId: medication.id, clientId: "removed" },
  });
  const conversation = await prisma.coachConversation.create({
    data: {
      userId: user.id,
      messages: {
        create: {
          role: "assistant",
          encryptedContent: new Uint8Array(encryptBytes(Buffer.from("answer"))),
        },
      },
    },
    include: { messages: true },
  });
  await prisma.recommendationFeedback.create({
    data: {
      userId: user.id,
      recommendationId: "coach",
      recommendationSeverity: "info",
      metricSourceType: "coach",
      metricSourceTimeRange: "all",
      helpful: true,
      providerType: "mock",
      promptVersion: "1",
      targetType: "coach",
      coachMessageId: conversation.messages[0]!.id,
    },
  });
  return { user, workout, document, medication };
}

async function storeCopy(userId: string) {
  const run = await handleDataBackup([
    {
      id: "job",
      name: "data-backup",
      data: null,
    } as Job<DataBackupPayload | null>,
  ]);
  expect(run.ok).toBe(true);
  return getPrismaClient().dataBackup.findFirstOrThrow({
    where: { userId, type: "WEEKLY_AUTO" },
    select: STORED_BACKUP_SELECT,
  });
}

const restore = (
  userId: string,
  backup: Awaited<ReturnType<typeof storeCopy>>,
) =>
  restoreBackup({
    backup,
    actorUserId: userId,
    ipAddress: null,
    restoreInstanceSettings: false,
  });

describe("a restore over a live account", () => {
  it("leaves every row no copy holds as it was", async () => {
    const { user } = await liveAccount();
    const other = await makeUser();
    await trackedWorkout(other.id, "somebody-else");
    const before = await keptRows();
    for (const [table, rows] of Object.entries(before)) {
      expect(rows, `the fixture seeds ${table}`).not.toEqual([]);
    }
    const backup = await storeCopy(user.id);
    expect(await restore(user.id, backup)).toMatchObject({ ok: true });
    expect(await keptRows()).toEqual(before);
    // And a second time, from the same copy.
    expect(await restore(user.id, backup)).toMatchObject({ ok: true });
    expect(await keptRows()).toEqual(before);
  });

  it("drops only what belongs to a workout or document added since the copy", async () => {
    const { user } = await liveAccount();
    const before = await keptRows();
    const backup = await storeCopy(user.id);
    await trackedWorkout(user.id, "run-2");
    const { link } = await sharedDocument(user.id);
    expect(await restore(user.id, backup)).toMatchObject({ ok: true });
    const after = await keptRows();
    // The day's ledger row of the later workout stays, without its workout.
    const claims = "workout_insight_generation_claims";
    expect(after[claims]).toHaveLength(2);
    expect({ ...after, [claims]: null }).toEqual({ ...before, [claims]: null });
    // The later link itself is not the restore's to end.
    expect(
      await getPrismaClient().clinicianShareLink.count({
        where: { id: link.id },
      }),
    ).toBe(1);
  });

  it("keeps a paragraph, a snooze and a removed step only while they still fit", async () => {
    const prisma = getPrismaClient();
    const { user, workout, medication } = await liveAccount();
    await prisma.medicationDoseChange.create({
      data: {
        medicationId: medication.id,
        clientId: "back-with-the-copy",
        effectiveFrom: new Date("2026-02-01"),
        doseValue: 5,
        doseUnit: "mg",
      },
    });
    const backup = await storeCopy(user.id);
    await prisma.workout.update({
      where: { id: workout.id },
      data: { totalDistanceM: 1200 },
    });
    await prisma.medication.update({
      where: { id: medication.id },
      data: { snoozedUntil: new Date("2098-01-01T00:00:00Z") },
    });
    await prisma.medicationDoseChange.deleteMany({});
    await prisma.medicationDoseChangeTombstone.create({
      data: { medicationId: medication.id, clientId: "back-with-the-copy" },
    });
    expect(await restore(user.id, backup)).toMatchObject({ ok: true });

    expect(await prisma.workoutRoute.count()).toBe(1);
    expect(await prisma.workoutSamples.count()).toBe(1);
    expect(await prisma.workoutInsight.count()).toBe(0);
    expect(
      await prisma.workoutInsightGenerationClaim.findFirst(),
    ).toMatchObject({ workoutId: null });
    expect(await prisma.medicationSnooze.count()).toBe(0);
    expect(
      (await prisma.medicationDoseChangeTombstone.findMany()).map(
        (t) => t.clientId,
      ),
    ).toEqual(["removed"]);
    expect(await prisma.medicationDoseChange.count()).toBe(1);
  });

  it("does not share a deleted document again when the copy brings it back", async () => {
    const prisma = getPrismaClient();
    const { user, document } = await liveAccount();
    const backup = await storeCopy(user.id);
    await prisma.inboundDocument.update({
      where: { id: document.id },
      data: { deletedAt: new Date() },
    });
    expect(await restore(user.id, backup)).toMatchObject({ ok: true });
    expect(
      await prisma.inboundDocument.findUnique({ where: { id: document.id } }),
    ).toMatchObject({ deletedAt: null });
    expect(await prisma.clinicianShareLinkDocument.count()).toBe(0);
  });

  it("loses nothing when it fails after the rows were put aside", async () => {
    const { user } = await liveAccount();
    const before = await keptRows();
    const backup = await storeCopy(user.id);
    const steps = RESTORE_STEPS as RestoreStep[];
    steps.push({
      name: "fails",
      run: async ({ tx }) => {
        expect(await tx.workoutRoute.count()).toBe(0);
        throw new Error("stopped");
      },
    });
    try {
      expect(await restore(user.id, backup)).toMatchObject({ ok: false });
    } finally {
      steps.pop();
    }
    expect(await keptRows()).toEqual(before);
  });
});

describe("a person's own export, which names no workout ids", () => {
  it("finds the workout by its source key and the medication by its entry", async () => {
    const prisma = getPrismaClient();
    const { user, document } = await liveAccount();
    // Such a file with documents in it is refused, so the account has none.
    await prisma.inboundDocument.delete({ where: { id: document.id } });
    const before = await keptRows();
    const { payload } = await buildFullBackupPayload(prisma, user.id);
    expect(payload).toMatchObject({
      workouts: [expect.not.objectContaining({ id: expect.anything() })],
    });
    const backup = await prisma.dataBackup.create({
      data: {
        userId: user.id,
        type: "MANUAL_UPLOAD_1",
        data: encrypt(JSON.stringify(payload)),
      },
      select: STORED_BACKUP_SELECT,
    });
    expect(await restore(user.id, backup)).toMatchObject({ ok: true });

    const route = await prisma.workoutRoute.findFirstOrThrow({
      include: { workout: true },
    });
    expect(route.workout.externalId).toBe("run-1");
    const samples = await prisma.workoutSamples.findFirstOrThrow();
    expect(samples.workoutId).toBe(route.workoutId);
    const medication = await prisma.medication.findFirstOrThrow();
    const removed = await prisma.medicationDoseChangeTombstone.findMany();
    expect(removed).toMatchObject([
      { medicationId: medication.id, clientId: "removed" },
    ]);
    const [was] = before.workout_routes as Array<Record<string, unknown>>;
    const [is] = (await keptRows()).workout_routes as Array<
      Record<string, unknown>
    >;
    expect(is).toEqual({ ...was, workout_id: route.workoutId });
  });
});
