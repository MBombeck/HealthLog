/**
 * A glucose marker in mg/dL, its readings and the routes that change them,
 * for the tests of a marker's unit change. The caller mocks `next/headers`.
 */
import { NextRequest } from "next/server";
import { expect } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { legacyStreamedBlobFrom } from "@/__tests__/helpers/legacy-backup-blob";

import { cookieJar } from "./mock-next-headers";
import { POST as RESTORE_BACKUP } from "./restore-job-driver";
import { getPrismaClient, truncateAllTables } from "./setup";

export const OWNER = "user-unit-change";
export const MGDL_PER_MMOL = 18.0182;

export async function signIn(userId: string) {
  const session = await getPrismaClient().session.create({
    data: { userId, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
  return session;
}

/** An account with one signed-in owner, before each test. */
export async function freshOwner() {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  cookieJar.clear();
  await prisma.user.create({
    data: { id: OWNER, username: "unit-change", email: "uc@example.test" },
  });
  await signIn(OWNER);
}

export const params = (id: string) => ({ params: Promise.resolve({ id }) });

export function request(method: string, path: string, body?: unknown) {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

export async function putMarker(id: string, body: unknown) {
  const { PUT } = await import("@/app/api/biomarkers/[id]/route");
  const res = await PUT(
    request("PUT", `/api/biomarkers/${id}`, body),
    params(id),
  );
  return { status: res.status, body: await res.json() };
}

export async function putReading(id: string, body: unknown) {
  const { PUT } = await import("@/app/api/labs/[id]/route");
  const res = await PUT(request("PUT", `/api/labs/${id}`, body), params(id));
  return { status: res.status, body: await res.json() };
}

export async function postReading(body: Record<string, unknown>) {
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
export async function seedGlucose() {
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

export const COLUMNS = {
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
export async function stored(markerId: string) {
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

export const toMmol = { unit: "mmol/L", unitConversion: { from: "mg/dL" } };
export const toMgdl = { unit: "mg/dL", unitConversion: { from: "mmol/L" } };

/** Merge `sourceIds` into `target`. */
export async function mergeMarkers(target: string, sourceIds: string[]) {
  const { POST } = await import("@/app/api/biomarkers/[id]/merge/route");
  const res = await POST(
    request("POST", `/api/biomarkers/${target}/merge`, {
      sourceIds,
      dryRun: false,
    }),
    params(target),
  );
  return { status: res.status, body: await res.json() };
}

/** Delete one reading, then undo it. */
export async function deleteReading(id: string) {
  const { DELETE } = await import("@/app/api/labs/[id]/route");
  const res = await DELETE(request("DELETE", `/api/labs/${id}`), params(id));
  expect(res.status).toBe(200);
}

export async function undoDelete(id: string): Promise<number> {
  const { POST } = await import("@/app/api/labs/restore/route");
  const res = await POST(request("POST", "/api/labs/restore", { ids: [id] }));
  return (await res.json()).data.restored;
}

/** The marker's readings as the list answers them, newest first. */
export async function listed(markerId: string) {
  const { GET } = await import("@/app/api/labs/route");
  const res = await GET(
    request("GET", `/api/labs?biomarkerId=${markerId}&limit=500`),
  );
  return (await res.json()).data.results as Array<Record<string, unknown>>;
}

/** Import rows of "date,analyte,value,unit". */
export async function importCsv(stream: ReadableStream<Uint8Array>) {
  const { importLabsCsv } = await import("@/lib/import/labs-csv");
  const { labsCsvQuerySchema } =
    await import("@/lib/validations/record-import");
  return importLabsCsv({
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
    stream,
  });
}

/** The account's backup file as it stands now. */
export async function backUp() {
  const { streamFullBackupJson } =
    await import("@/lib/export/full-backup-stream");
  return legacyStreamedBlobFrom(async (write) => {
    await streamFullBackupJson(getPrismaClient(), OWNER, write, {
      purpose: "disaster-recovery",
      exportedAt: new Date(),
    });
  });
}

/** Restore that file over whatever the account holds. */
export async function restoreFrom(data: Awaited<ReturnType<typeof backUp>>) {
  const prisma = getPrismaClient();
  await prisma.user.update({ where: { id: OWNER }, data: { role: "ADMIN" } });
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
  await signIn(OWNER);
}

/** Back the account up, delete it, and restore it from that file. */
export async function backUpAndRestore() {
  const prisma = getPrismaClient();
  const data = await backUp();
  await prisma.user.delete({ where: { id: OWNER } });
  await prisma.user.create({
    data: { id: OWNER, username: "unit-change", email: "uc@example.test" },
  });
  await signIn(OWNER);
  await restoreFrom(data);
}
