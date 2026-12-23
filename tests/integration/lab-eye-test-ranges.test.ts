/**
 * An eye test's axis, ADD and PD (#1786) take only the values a prescription
 * can hold. A marker made from one of those templates refuses a hand-entered
 * reading outside its range, on the way in and on an edit, and writes nothing;
 * a reading inside it, and any reading of a marker without a range, writes.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cookieJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

const USER_ID = "user-lab-eye-ranges";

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
      set: (name: string, value: string) => {
        cookieJar.set(name, value);
      },
      delete: (name: string) => {
        cookieJar.delete(name);
      },
    })),
  };
});

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  const prisma = getPrismaClient();
  await prisma.user.create({
    data: {
      id: USER_ID,
      username: "lab-eye-ranges",
      email: "lab-eye-ranges@example.test",
    },
  });
  const session = await prisma.session.create({
    data: { userId: USER_ID, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
});

const TAKEN_AT = "2026-07-10T12:00:00.000Z";

function req(path: string, method: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function postLab(body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/labs/route");
  const res = await POST(
    req("/api/labs", "POST", { takenAt: TAKEN_AT, ...body }),
  );
  return { status: res.status, body: await res.json() };
}

async function putLab(id: string, body: Record<string, unknown>) {
  const { PUT } = await import("@/app/api/labs/[id]/route");
  const res = await PUT(req(`/api/labs/${id}`, "PUT", body), {
    params: Promise.resolve({ id }),
  });
  return { status: res.status, body: await res.json() };
}

const labCount = () =>
  getPrismaClient().labResult.count({ where: { userId: USER_ID } });

describe("eye test ranges", () => {
  it("refuses an axis past 180 degrees and keeps one inside", async () => {
    const refused = await postLab({
      analyte: "Axis, right eye",
      value: 190,
      unit: "°",
    });
    expect(refused.status).toBe(422);
    expect(refused.body.meta).toMatchObject({
      errorCode: "labs.value.outOfRange",
      min: 0,
      max: 180,
    });
    expect(await labCount()).toBe(0);

    const kept = await postLab({
      analyte: "Axis, right eye",
      value: 175,
      unit: "°",
    });
    expect(kept.status).toBe(201);
    expect(await labCount()).toBe(1);
  });

  it("refuses an edit that moves a PD out of range", async () => {
    const created = await postLab({
      analyte: "Pupillary distance (PD), both eyes",
      value: 63,
      unit: "mm",
    });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;

    const refused = await putLab(id, { value: 630 });
    expect(refused.status).toBe(422);
    expect(refused.body.meta.errorCode).toBe("labs.value.outOfRange");
    const row = await getPrismaClient().labResult.findUniqueOrThrow({
      where: { id },
    });
    expect(row.value).toBe(63);

    expect((await putLab(id, { value: 64.5 })).status).toBe(200);
  });

  it("leaves a marker without a range alone", async () => {
    const { status } = await postLab({
      analyte: "Sphere, right eye",
      value: -12.5,
      unit: "dpt",
    });
    expect(status).toBe(201);
  });
});
