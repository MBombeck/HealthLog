/**
 * An admin's lists cover other people's medications without naming them: the
 * token a medication's endpoint is given carries the medication in its name,
 * and the look at today's doses walks every plan on the instance.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET as listAdminTokens } from "@/app/api/admin/tokens/route";
import { POST as checkReminders } from "@/app/api/admin/notifications/reminder-check/route";
import { PUT as setEndpoint } from "@/app/api/medications/[id]/api-endpoint/route";
import { GET as listOwnTokens } from "@/app/api/tokens/route";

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
      set: (name: string, value: string) => {
        cookieJar.set(name, value);
      },
      delete: (name: string) => {
        cookieJar.delete(name);
      },
    })),
  };
});

const MEDICATION = "Sertraline";

const request = (path: string, method: string, body?: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });

async function signIn(userId: string) {
  const session = await getPrismaClient().session.create({
    data: { userId, expiresAt: new Date(Date.now() + 600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
}

beforeEach(async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  await prisma.appSettings.create({
    data: { id: "singleton", apiEnabled: true, mfaRequiredForAdmins: false },
  });
  for (const [id, role] of [
    ["the-owner", "USER"],
    ["the-admin", "ADMIN"],
  ] as const) {
    await prisma.user.create({
      data: { id, username: id, role, timezone: "UTC" },
    });
  }
});

describe("an admin reading other people's medications", () => {
  it("sees whose they are and never what they are", async () => {
    const medication = await getPrismaClient().medication.create({
      data: {
        userId: "the-owner",
        name: MEDICATION,
        dose: "50 mg",
        schedules: { create: { windowStart: "08:00", windowEnd: "09:00" } },
      },
    });
    await signIn("the-owner");
    const enabled = await setEndpoint(
      request(`/api/medications/${medication.id}/api-endpoint`, "PUT", {
        enabled: true,
      }),
      { params: Promise.resolve({ id: medication.id }) },
    );
    expect(enabled.status).toBe(201);
    // The owner tells the endpoints apart by the medication.
    const own = await listOwnTokens(request("/api/tokens", "GET"));
    expect(await own.text()).toContain(`API Endpoint: ${MEDICATION}`);

    await signIn("the-admin");
    const tokens = await listAdminTokens(request("/api/admin/tokens", "GET"));
    const tokensText = await tokens.text();
    expect(JSON.parse(tokensText).data).toMatchObject([
      { name: "API Endpoint", user: { username: "the-owner" } },
    ]);
    const check = await checkReminders(
      request("/api/admin/notifications/reminder-check", "POST"),
    );
    const checkText = await check.text();
    expect(JSON.parse(checkText).data.medications).toMatchObject([
      { id: medication.id, user: "the-owner" },
    ]);
    for (const text of [tokensText, checkText]) {
      expect(text).not.toMatch(/Sertraline|50 mg/);
    }
  });
});
