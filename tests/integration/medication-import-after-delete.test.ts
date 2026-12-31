/**
 * Importing a dose history again after deleting it, through the routes a
 * person uses. A deleted dose keeps its row and its replay key, and the unique
 * on `(user_id, idempotency_key)` covers deleted rows, so the import has to
 * free the key or the dose is dropped as already recorded.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { DELETE as purgeIntakes } from "@/app/api/medications/[id]/intake/purge/route";
import {
  DELETE as deleteIntake,
  PUT as correctIntake,
} from "@/app/api/medications/[id]/intake/[eventId]/route";
import { POST as importIntakes } from "@/app/api/medications/[id]/intake/import/route";
import { toJson } from "@/lib/db";
import {
  _setMedicationIntakeImportPrismaForTests,
  processMedicationIntakeImportJob,
} from "@/lib/jobs/medication-intake-import";
import { medicationImportIdempotencyKey } from "@/lib/medications/intake-import-payload";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import { callRoute, type RouteAuth } from "../kit/call-route";
import {
  makeMedication,
  makeSession,
  makeToken,
  makeUser,
} from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: () => ({ send: async () => crypto.randomUUID() }),
}));

const prisma = getPrismaClient();

beforeEach(async () => {
  await truncateAllTables(prisma);
  _setMedicationIntakeImportPrismaForTests(prisma);
});

afterAll(() => {
  _setMedicationIntakeImportPrismaForTests(null);
});

type Row = { datum: string; uhrzeit: string };

function days(count: number, times: string[]): Row[] {
  return Array.from({ length: count }, (_, i) =>
    new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10),
  ).flatMap((datum) => times.map((uhrzeit) => ({ datum, uhrzeit })));
}

async function setUp(timezone: string) {
  const user = await makeUser({ timezone });
  const auth = await makeSession(user);
  const med = await makeMedication(user, { unitsPerDose: 1 });
  const box = await prisma.medicationInventoryItem.create({
    data: {
      userId: user.id,
      medicationId: med.id,
      unitsTotal: 500,
      unitsRemaining: 500,
      // A pack covers the doses of the day it was registered and later.
      createdAt: new Date("2026-01-01T00:00:00Z"),
    },
  });
  return { user, auth, med, box };
}

async function queueImport(auth: RouteAuth, id: string, rows: Row[]) {
  const answer = await callRoute<{ jobId: string }>(importIntakes, {
    method: "POST",
    route: "/api/medications/{id}/intake/import",
    params: { id },
    body: rows,
    auth,
  });
  expect(answer.status).toBe(202);
  return answer.data.jobId;
}

async function runImport(auth: RouteAuth, id: string, rows: Row[]) {
  return processMedicationIntakeImportJob(await queueImport(auth, id, rows));
}

/** An import the earlier version finished: its rows at the given instants. */
async function earlierImport(
  userId: string,
  medicationId: string,
  instants: Date[],
) {
  const job = await prisma.medicationIntakeImportJob.create({
    data: {
      recordUserId: userId,
      actorUserId: userId,
      medicationId,
      payload: toJson({
        entries: instants.map((at) => ({
          scheduledFor: at.toISOString(),
          takenAt: at.toISOString(),
          idempotencyKey: medicationImportIdempotencyKey(medicationId, at),
        })),
      }),
      progress: toJson({
        processed: 0,
        total: instants.length,
        imported: 0,
        skippedByReason: {},
        touchedDays: [],
      }),
    },
  });
  await processMedicationIntakeImportJob(job.id);
}

async function purge(auth: RouteAuth, id: string) {
  const answer = await callRoute(purgeIntakes, {
    method: "DELETE",
    route: "/api/medications/{id}/intake/purge",
    params: { id },
    auth,
  });
  expect(answer.status).toBe(200);
}

async function warns(auth: RouteAuth, id: string, rows: Row[]) {
  const answer = await callRoute<{ repeatsEarlierImport: boolean }>(
    importIntakes,
    {
      method: "POST",
      route: "/api/medications/{id}/intake/import",
      params: { id },
      query: { dryRun: 1 },
      body: rows,
      auth,
    },
  );
  expect(answer.status).toBe(200);
  return answer.data.repeatsEarlierImport;
}

async function liveInstants(medicationId: string) {
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: { medicationId, deletedAt: null },
    orderBy: { scheduledFor: "asc" },
    select: { scheduledFor: true },
  });
  return rows.map((row) => row.scheduledFor.toISOString());
}

async function unitsLeft(id: string) {
  const box = await prisma.medicationInventoryItem.findUniqueOrThrow({
    where: { id },
  });
  return Number(box.unitsRemaining);
}

describe("importing a dose history again after deleting it", () => {
  // The offsets are winter ones: Berlin +1, New York -5, Tokyo +9. The times
  // are chosen so that the instant the earlier version stored for one row is
  // the right instant of another.
  it.each([
    ["America/New_York", 5, ["08:00:00", "14:00:00"]],
    ["Asia/Tokyo", -9, ["08:00:00", "16:00:00"]],
  ])("%s: every dose lands at its own time", async (zone, toUtc, times) => {
    const { user, auth, med } = await setUp(zone);
    const rows = days(10, times);
    const at = (row: Row, hours: number) =>
      new Date(Date.parse(`${row.datum}T${row.uhrzeit}Z`) + hours * 3_600_000);

    // What the earlier version stored: the rows read in the server's zone.
    await earlierImport(
      user.id,
      med.id,
      rows.map((row) => at(row, -1)),
    );
    expect(await liveInstants(med.id)).toHaveLength(20);

    await purge(auth, med.id);
    const result = await runImport(auth, med.id, rows);

    expect(result).toMatchObject({ imported: 20, skipped: 0 });
    expect(await liveInstants(med.id)).toEqual(
      rows.map((row) => at(row, toUtc).toISOString()).sort(),
    );
    // The deleted rows stay deleted: a synced client was told so.
    expect(
      await prisma.medicationIntakeEvent.count({
        where: { medicationId: med.id, deletedAt: { not: null } },
      }),
    ).toBe(20);
  });

  it("does not take the same doses from the stock twice", async () => {
    const { auth, med, box } = await setUp("Europe/Berlin");
    const rows = days(10, ["08:00:00"]);
    await runImport(auth, med.id, rows);
    expect(await unitsLeft(box.id)).toBe(490);

    // Clearing the history returns nothing to the box, deleting one dose does.
    await purge(auth, med.id);
    await runImport(auth, med.id, rows);
    expect(await unitsLeft(box.id)).toBe(490);

    const one = await prisma.medicationIntakeEvent.findFirstOrThrow({
      where: { medicationId: med.id, deletedAt: null },
    });
    const removed = await callRoute(deleteIntake, {
      method: "DELETE",
      route: "/api/medications/{id}/intake/{eventId}",
      params: { id: med.id, eventId: one.id },
      auth,
    });
    expect(removed.status).toBe(200);
    expect(await unitsLeft(box.id)).toBe(491);
    expect(await runImport(auth, med.id, rows)).toMatchObject({
      imported: 1,
      skipped: 9,
    });
    expect(await unitsLeft(box.id)).toBe(490);
    expect(await liveInstants(med.id)).toHaveLength(10);
  });

  it("a restart in the middle of the import doubles nothing", async () => {
    const { auth, med, box } = await setUp("Europe/Berlin");
    const rows = days(125, ["08:00:00", "20:00:00"]);
    await runImport(auth, med.id, rows);
    await purge(auth, med.id);
    const jobId = await queueImport(auth, med.id, rows);

    // The second chunk writes its rows and the process dies before the commit.
    let chunks = 0;
    _setMedicationIntakeImportPrismaForTests({
      $transaction: (
        work: (tx: Prisma.TransactionClient) => Promise<unknown>,
        options?: { timeout?: number },
      ) =>
        prisma.$transaction(async (tx) => {
          const outcome = await work(tx);
          chunks += 1;
          if (chunks === 2) throw new Error("process stopped");
          return outcome;
        }, options),
    } as unknown as PrismaClient);
    await expect(processMedicationIntakeImportJob(jobId)).rejects.toThrow(
      "process stopped",
    );
    expect(await liveInstants(med.id)).toHaveLength(100);

    _setMedicationIntakeImportPrismaForTests(prisma);
    await Promise.all([
      processMedicationIntakeImportJob(jobId),
      processMedicationIntakeImportJob(jobId),
    ]);
    await processMedicationIntakeImportJob(jobId);

    const live = await liveInstants(med.id);
    expect(live).toHaveLength(250);
    expect(new Set(live).size).toBe(250);
    expect(await unitsLeft(box.id)).toBe(250);
    const job = await prisma.medicationIntakeImportJob.findUniqueOrThrow({
      where: { id: jobId },
    });
    expect(job.result).toMatchObject({ imported: 250, skipped: 0 });
  });

  /** One dose, deleted through the route the history uses. */
  async function deleteFirst(auth: RouteAuth, medicationId: string) {
    const first = await prisma.medicationIntakeEvent.findFirstOrThrow({
      where: { medicationId, deletedAt: null },
      orderBy: { scheduledFor: "asc" },
    });
    const removed = await callRoute(deleteIntake, {
      method: "DELETE",
      route: "/api/medications/{id}/intake/{eventId}",
      params: { id: medicationId, eventId: first.id },
      auth,
    });
    expect(removed.status).toBe(200);
    return first.scheduledFor.toISOString();
  }

  it("a dose deleted while the import waits or is started again stays deleted", async () => {
    const { auth, med, box } = await setUp("Europe/Berlin");
    const rows = days(3, ["08:00:00"]);
    await runImport(auth, med.id, rows);
    const before = await deleteFirst(auth, med.id);

    const jobId = await queueImport(auth, med.id, rows);
    const since = await deleteFirst(auth, med.id);
    const { createdAt } =
      await prisma.medicationIntakeImportJob.findUniqueOrThrow({
        where: { id: jobId },
      });
    // Not the same millisecond as the submission, however fast the run is.
    await prisma.medicationIntakeEvent.updateMany({
      where: {
        medicationId: med.id,
        scheduledFor: since,
        deletedAt: { not: null },
      },
      data: { deletedAt: new Date(createdAt.getTime() + 1) },
    });
    const queued = await prisma.medicationIntakeImportJob.findUniqueOrThrow({
      where: { id: jobId },
    });
    expect(await processMedicationIntakeImportJob(jobId)).toMatchObject({
      imported: 1,
      skipped: 2,
    });
    expect(await liveInstants(med.id)).toContain(before);
    expect(await liveInstants(med.id)).not.toContain(since);

    // The same job from its first row again, after one more dose was deleted.
    // A finished job drops its dose list, so the list is put back as well.
    await prisma.medicationIntakeEvent.updateMany({
      where: { medicationId: med.id, scheduledFor: before, deletedAt: null },
      data: { deletedAt: new Date(createdAt.getTime() + 2) },
    });
    await prisma.medicationIntakeImportJob.update({
      where: { id: jobId },
      data: {
        status: "queued",
        progress: queued.progress ?? {},
        payload: queued.payload ?? {},
      },
    });
    expect(await processMedicationIntakeImportJob(jobId)).toMatchObject({
      imported: 0,
      skipped: 3,
    });
    expect(await liveInstants(med.id)).toHaveLength(1);
    expect(await unitsLeft(box.id)).toBe(498);
  });

  it("a script that sends the list again brings nothing back", async () => {
    const { user, auth, med } = await setUp("Europe/Berlin");
    const rows = days(3, ["08:00:00"]);
    const token = await makeToken(user);
    await runImport(token, med.id, rows);
    const gone = await deleteFirst(auth, med.id);

    expect(await runImport(token, med.id, rows)).toMatchObject({
      imported: 0,
      skipped: 3,
    });
    expect(await liveInstants(med.id)).not.toContain(gone);

    // The person importing the same list does.
    expect(await runImport(auth, med.id, rows)).toMatchObject({ imported: 1 });
    expect(await liveInstants(med.id)).toContain(gone);
  });

  it("a corrected dose stays corrected, and comes back once it is deleted", async () => {
    const { auth, med } = await setUp("Europe/Berlin");
    const rows = days(1, ["08:00:00"]);
    await runImport(auth, med.id, rows);
    const imported = await prisma.medicationIntakeEvent.findFirstOrThrow({
      where: { medicationId: med.id },
    });
    const corrected = await callRoute(correctIntake, {
      method: "PUT",
      route: "/api/medications/{id}/intake/{eventId}",
      params: { id: med.id, eventId: imported.id },
      body: { skipped: true, takenAt: null },
      auth,
    });
    expect(corrected.status).toBe(200);
    const live = () =>
      prisma.medicationIntakeEvent.findMany({
        where: { medicationId: med.id, deletedAt: null },
        select: { skipped: true, takenAt: true },
      });

    expect(await runImport(auth, med.id, rows)).toMatchObject({
      imported: 0,
      skipped: 1,
    });
    expect(await live()).toEqual([{ skipped: true, takenAt: null }]);

    await purge(auth, med.id);
    expect(await runImport(auth, med.id, rows)).toMatchObject({
      imported: 1,
      skipped: 0,
    });
    expect(await live()).toEqual([
      { skipped: false, takenAt: imported.takenAt },
    ]);
  });

  it("a dose that comes back onto an open slot draws from the stock once", async () => {
    const { user, auth, med, box } = await setUp("Europe/Berlin");
    const rows = days(2, ["08:00:00"]);
    await runImport(auth, med.id, rows);
    const [first, second] = await prisma.medicationIntakeEvent.findMany({
      where: { medicationId: med.id },
      orderBy: { scheduledFor: "asc" },
    });
    // The second was moved by a quarter of an hour before it was deleted.
    const moved = await callRoute(correctIntake, {
      method: "PUT",
      route: "/api/medications/{id}/intake/{eventId}",
      params: { id: med.id, eventId: second!.id },
      body: {
        takenAt: new Date(second!.takenAt!.getTime() + 900_000).toISOString(),
      },
      auth,
    });
    expect(moved.status).toBe(200);
    expect(await unitsLeft(box.id)).toBe(498);
    await purge(auth, med.id);
    await prisma.medicationIntakeEvent.create({
      data: {
        userId: user.id,
        medicationId: med.id,
        scheduledFor: first!.scheduledFor,
        source: "REMINDER",
      },
    });

    expect(await runImport(auth, med.id, rows)).toMatchObject({
      imported: 2,
      skipped: 0,
    });
    expect(await liveInstants(med.id)).toHaveLength(2);
    expect(await unitsLeft(box.id)).toBe(498);
  });
});

describe("the check before importing a list again", () => {
  // The times lie five hours apart, New York's winter offset from the test
  // server's zone (UTC): the old time of 13:00 is the right time of 08:00.
  const rows = days(5, ["08:00:00", "13:00:00"]);
  const inServerZone = (row: Row) => new Date(`${row.datum}T${row.uhrzeit}`);

  it("warns while the doses of the earlier import are there, and never refuses", async () => {
    const { user, auth, med } = await setUp("America/New_York");
    expect(await warns(auth, med.id, rows)).toBe(false);
    await earlierImport(user.id, med.id, rows.map(inServerZone));
    // The nightly cleanup drops the job row; the doses are what stays.
    await prisma.medicationIntakeImportJob.deleteMany();

    expect(await warns(auth, med.id, rows)).toBe(true);
    // A part of the list doubles too, and so does a list that has grown.
    expect(await warns(auth, med.id, rows.slice(0, 3))).toBe(true);
    expect(await warns(auth, med.id, days(7, ["08:00:00", "13:00:00"]))).toBe(
      true,
    );
    // The check itself imports nothing.
    expect(await liveInstants(med.id)).toHaveLength(10);
    expect(await prisma.medicationIntakeImportJob.count()).toBe(0);

    // Replaced as the changelog says: the list is right now, and a further
    // import of it, or of a longer one, finds every dose.
    await purge(auth, med.id);
    expect(await warns(auth, med.id, rows)).toBe(false);
    expect(await runImport(auth, med.id, rows)).toMatchObject({ imported: 10 });
    expect(await warns(auth, med.id, rows)).toBe(false);
    expect(await warns(auth, med.id, days(7, ["08:00:00", "13:00:00"]))).toBe(
      false,
    );
    expect(await runImport(auth, med.id, rows)).toMatchObject({ imported: 0 });
  });

  it("is about doses that are then stored twice, and is quiet once they are", async () => {
    const { user, auth, med } = await setUp("America/New_York");
    const list = days(5, ["08:00:00", "14:00:00"]);
    await earlierImport(user.id, med.id, list.map(inServerZone));
    // An open dose at its right time is filled by the import, and doubles too.
    await prisma.medicationIntakeEvent.create({
      data: {
        userId: user.id,
        medicationId: med.id,
        scheduledFor: new Date("2026-01-05T13:00:00Z"),
        source: "REMINDER",
      },
    });
    expect(await warns(auth, med.id, list)).toBe(true);
    expect(await runImport(auth, med.id, list)).toMatchObject({ imported: 10 });
    expect(await liveInstants(med.id)).toHaveLength(20);
    expect(await warns(auth, med.id, list)).toBe(false);
  });

  it("stays quiet for a record in the server's own zone", async () => {
    const { user, auth, med } = await setUp("UTC");
    await earlierImport(user.id, med.id, rows.map(inServerZone));
    expect(await warns(auth, med.id, rows)).toBe(false);
  });
});
