/**
 * Two writers on a marker's units at once, against a real Postgres: an edit
 * of a reading that lands while a factor correction rewrites the marker's
 * readings keeps the person's number, and two edits of the set that overlap
 * leave one of the sets they sent rather than a mix of both.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import type { Prisma } from "@/generated/prisma/client";
import { cookieJar } from "./mock-next-headers";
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

const USER_ID = "user-biomarker-unit-races";

beforeEach(async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  cookieJar.clear();
  await prisma.user.create({
    data: { id: USER_ID, username: "bm-races", email: "bm-races@example.test" },
  });
  const session = await prisma.session.create({
    data: { userId: USER_ID, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
});

function json(body: unknown, url: string, method: string) {
  return new NextRequest(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });

async function seedMarker() {
  return getPrismaClient().biomarker.create({
    data: { userId: USER_ID, name: "Erythrocytes", unit: "10^3/µL" },
  });
}

/** Sessions of this database waiting on a lock another holds. */
async function lockWaiters(): Promise<number> {
  const rows = await getPrismaClient().$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n FROM pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock'`;
  return Number(rows[0]!.n);
}

async function waitForLockWaiters(n: number) {
  const deadline = Date.now() + 10_000;
  while ((await lockWaiters()) < n) {
    if (Date.now() > deadline) throw new Error(`fewer than ${n} lock waiters`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("marker units under concurrent writers", () => {
  it("keeps a reading edited while a corrected factor rewrites the marker", async () => {
    const prisma = getPrismaClient();
    const marker = await seedMarker();
    const reading = await prisma.labResult.create({
      data: {
        userId: USER_ID,
        biomarkerId: marker.id,
        analyte: "Erythrocytes",
        value: 4600,
        unit: "10^3/µL",
        sourceValue: 4.6,
        sourceUnit: "mil/mm3",
        takenAt: new Date("2026-12-01T08:00:00.000Z"),
      },
    });
    const { reconvertMarkerReadings } =
      await import("@/lib/labs/marker-unit-reconvert");
    const { PUT } = await import("@/app/api/labs/[id]/route");

    // The person corrects the reading after the rewrite has read it and
    // before it writes: the edit commits on its own connection in between.
    const editBetween = (tx: Prisma.TransactionClient) =>
      new Proxy(tx, {
        get(target, prop, receiver) {
          if (prop !== "labResult") return Reflect.get(target, prop, receiver);
          const model = target.labResult;
          return new Proxy(model, {
            get(m, p) {
              if (p === "findMany") {
                return async (args: Prisma.LabResultFindManyArgs) => {
                  const rows = await m.findMany(args);
                  const res = await PUT(
                    json(
                      { value: 4700 },
                      `http://localhost/api/labs/${reading.id}`,
                      "PUT",
                    ),
                    params(reading.id),
                  );
                  expect(res.status).toBe(200);
                  return rows;
                };
              }
              const v = Reflect.get(m, p);
              return typeof v === "function" ? v.bind(m) : v;
            },
          });
        },
      });

    // Control: without an edit in between, the factor rewrites the reading,
    // so the case below is not passing because nothing was due.
    const control = await prisma.$transaction((tx) =>
      reconvertMarkerReadings(tx, USER_ID, marker, [
        { unit: "mil/mm3", factor: 1100 },
      ]),
    );
    expect(control).toBe(1);
    await prisma.labResult.update({
      where: { id: reading.id },
      data: { value: 4600 },
    });

    const raced = await prisma.$transaction((tx) =>
      reconvertMarkerReadings(editBetween(tx), USER_ID, marker, [
        { unit: "mil/mm3", factor: 1100 },
      ]),
    );

    const after = await prisma.labResult.findUniqueOrThrow({
      where: { id: reading.id },
      select: { value: true, sourceValue: true, sourceUnit: true },
    });
    expect(after).toEqual({ value: 4700, sourceValue: null, sourceUnit: null });
    expect(raced).toBe(0);
  });

  it("stores one of two overlapping sets, never the union of both", async () => {
    const prisma = getPrismaClient();
    const marker = await seedMarker();
    await prisma.biomarkerUnit.create({
      data: {
        userId: USER_ID,
        biomarkerId: marker.id,
        unit: "mil/mm3",
        unitNormalised: "mil/mm3",
        factor: 1000,
      },
    });
    const held = await prisma.biomarkerUnit.findFirstOrThrow({
      where: { biomarkerId: marker.id },
      select: { id: true },
    });
    const { PUT } = await import("@/app/api/biomarkers/[id]/route");
    const put = (units: { unit: string; factor: number }[]) =>
      PUT(
        json({ units }, `http://localhost/api/biomarkers/${marker.id}`, "PUT"),
        params(marker.id),
      );

    // A third session holds the unit row both edits want to remove, so both
    // are in flight at once; it lets go once both are waiting on a lock.
    let a: Promise<Response> | undefined;
    let b: Promise<Response> | undefined;
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM biomarker_units WHERE id = ${held.id} FOR UPDATE`;
        a = put([{ unit: "/nL", factor: 1000 }]);
        b = put([{ unit: "T/L", factor: 1000 }]);
        await waitForLockWaiters(2);
      },
      { timeout: 15_000 },
    );
    const [ra, rb] = await Promise.all([a!, b!]);
    expect(ra.status).toBe(200);
    expect(rb.status).toBe(200);

    const stored = (
      await prisma.biomarkerUnit.findMany({
        where: { biomarkerId: marker.id },
        select: { unit: true },
      })
    ).map((u) => u.unit);
    expect(stored).toHaveLength(1);
    expect(["/nL", "T/L"]).toContain(stored[0]);
  });
});
