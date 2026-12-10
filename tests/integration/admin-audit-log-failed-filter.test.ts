/**
 * `GET /api/admin/audit-log?outcome=failed` against Postgres.
 *
 * The login overview's "Failed only" view used to ask for one action name,
 * `auth.login.failed`, so a refused Bearer token, MFA code or refresh was
 * drawn as failed in the table and missing from the failed view. The filter
 * now reads the same list as the rows; these rows prove which ones come back.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
      set: (name: string, value: string) => {
        cookieJar.set(name, value);
      },
      delete: (name: string) => {
        cookieJar.delete(name);
      },
    })),
  };
});

const ADMIN = "user-admin-failed-filter";

const FAILED = [
  "auth.login.failed",
  "auth.mfa.failed",
  "auth.bearer.failure",
  "auth.token.refresh.failed",
];
const SUCCEEDED = ["auth.login.password", "auth.bearer.success"];

beforeEach(async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  cookieJar.clear();
  await prisma.user.create({
    data: {
      id: ADMIN,
      username: "admin-failed-filter",
      email: "admin-failed-filter@example.test",
      role: "ADMIN",
    },
  });
  const session = await prisma.session.create({
    data: { userId: ADMIN, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
  await prisma.auditLog.createMany({
    data: [...FAILED, ...SUCCEEDED, "documents.inbound.store"].map(
      (action) => ({ userId: ADMIN, action }),
    ),
  });
});

describe("GET /api/admin/audit-log with outcome=failed", () => {
  it("answers every refused credential and nothing else", async () => {
    const { GET } = await import("@/app/api/admin/audit-log/route");
    const res = await GET(
      new NextRequest(
        "http://localhost/api/admin/audit-log?page=1&perPage=50&filter=auth&outcome=failed",
      ),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { entries: Array<{ action: string }>; meta: { total: number } };
    };
    expect(body.data.entries.map((e) => e.action).sort()).toEqual(
      [...FAILED].sort(),
    );
    expect(body.data.meta.total).toBe(FAILED.length);
  });
});
