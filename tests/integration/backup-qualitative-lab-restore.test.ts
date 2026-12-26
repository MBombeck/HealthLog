/**
 * A backup holding a lab marker without a unit restores.
 *
 * A qualitative reading ("positive", "trace") has no unit, so its marker is
 * minted with an empty unit and the reading stored under it
 * (`POST /api/labs`). A number entered under that marker is kept the same way
 * until somebody gives the marker its unit in the editor, and a number
 * deleted before that keeps its empty unit for good. The backup schema
 * refused all or some of these, so the file the account's own backup wrote
 * could not be read back: neither the restore nor the preview nor the
 * download got past the parse. Asserted on rows through the real writer, the
 * real wire format, the real parser and the real restore, with the labs
 * removed first so the file is the only copy.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { encrypt } from "@/lib/crypto";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { parseBackupPayload } from "@/lib/validations/backup";
import { POST as RESTORE } from "./restore-job-driver";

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

vi.mock("@/lib/cache/invalidate", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/cache/invalidate")>();
  return { ...actual, invalidateUserData: vi.fn() };
});

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
});

async function addReading(body: object): Promise<string> {
  const { POST } = await import("@/app/api/labs/route");
  const created = await POST(
    new NextRequest("http://localhost/api/labs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  expect(created.status).toBe(201);
  const { data } = (await created.json()) as { data: { id: string } };
  return data.id;
}

describe("a backup with a lab marker without a unit", () => {
  it("restores the marker and every reading the app files under it", async () => {
    const prisma = getPrismaClient();
    const owner = await prisma.user.create({
      data: {
        username: "qualitative-lab-owner",
        email: "qualitative-lab-owner@example.test",
        role: "ADMIN",
      },
    });
    const session = await prisma.session.create({
      data: { userId: owner.id, expiresAt: new Date(Date.now() + 60_000) },
    });
    cookieJar.set("healthlog_session", session.id);

    // The real write path mints the marker with an empty unit, and keeps a
    // number entered under it.
    await addReading({
      analyte: "Urine glucose",
      valueText: "negative",
      takenAt: "2026-07-01T08:00:00.000Z",
    });
    const marker = await prisma.biomarker.findFirstOrThrow({
      where: { userId: owner.id },
    });
    expect(marker.unit).toBe("");
    await addReading({
      analyte: "Urine glucose",
      biomarkerId: marker.id,
      value: 5,
      takenAt: "2026-07-02T08:00:00.000Z",
    });
    const deleted = await addReading({
      analyte: "Urine glucose",
      biomarkerId: marker.id,
      value: 6,
      takenAt: "2026-07-03T08:00:00.000Z",
    });
    await prisma.labResult.update({
      where: { id: deleted },
      data: { deletedAt: new Date("2026-07-04T08:00:00.000Z") },
    });
    // A row an earlier document confirmation could leave behind.
    await prisma.labResult.create({
      data: {
        userId: owner.id,
        biomarkerId: marker.id,
        analyte: "Urine glucose",
        unit: "",
        source: "DOCUMENT",
        takenAt: new Date("2026-07-05T08:00:00.000Z"),
      },
    });
    const readings = () =>
      prisma.labResult.findMany({
        where: { userId: owner.id },
        orderBy: { takenAt: "asc" },
        select: {
          biomarkerId: true,
          value: true,
          valueText: true,
          unit: true,
          takenAt: true,
          deletedAt: true,
        },
      });
    const before = await readings();
    expect(before.map((r) => [r.value, r.valueText, r.unit])).toEqual([
      [null, "negative", ""],
      [5, null, ""],
      [6, null, ""],
      [null, null, ""],
    ]);

    // The portable file goes through the same parser.
    const { payload: portable } = await buildFullBackupPayload(
      prisma,
      owner.id,
      { purpose: "portable-export" },
    );
    expect(
      parseBackupPayload(JSON.stringify(portable)).labResults.map(
        (r) => r.value ?? r.valueText ?? null,
      ),
    ).toEqual(expect.arrayContaining(["negative", 5]));

    const { payload: built } = await buildFullBackupPayload(prisma, owner.id, {
      purpose: "disaster-recovery",
    });
    // The parse is where the file used to be refused.
    const parsed = parseBackupPayload(JSON.stringify(built));
    const backup = await prisma.dataBackup.create({
      data: {
        userId: owner.id,
        type: "QUALITATIVE_LAB_ROUND_TRIP",
        data: encrypt(JSON.stringify(parsed)),
      },
    });

    await prisma.labResult.deleteMany({ where: { userId: owner.id } });
    await prisma.biomarker.deleteMany({ where: { userId: owner.id } });

    const response = await RESTORE(
      new Request(`http://localhost/api/admin/backups/${backup.id}/restore`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: "RESTORE" }),
      }) as unknown as Parameters<typeof RESTORE>[0],
      { params: Promise.resolve({ id: backup.id }) },
    );
    expect(response.status).toBe(200);

    const restoredMarker = await prisma.biomarker.findFirstOrThrow({
      where: { userId: owner.id, name: "Urine glucose" },
    });
    expect(restoredMarker.unit).toBe("");
    expect(await readings()).toEqual(before);
  });
});
