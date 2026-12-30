/**
 * An as-needed medication warns when two doses or fewer are left, created
 * and stocked through the shipped routes (#2248).
 *
 * `asNeeded: true` stores no schedule row at all, so whether a medication is
 * taken as needed can only be read off the medication. A medication without a
 * plan that is not as-needed (one mirrored from Apple Health) has no floor and
 * stays silent.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { runMedicationLowStockTick } from "@/lib/jobs/medication-low-stock";
import { MEDICATION_LOW_STOCK_LOCAL_HOUR } from "@/lib/jobs/medication-low-stock-queue";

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

const USER = "user-low-stock-prn";
const prisma = () => getPrismaClient();

beforeEach(async () => {
  await truncateAllTables(prisma());
  cookieJar.clear();
  headerJar.clear();
  await prisma().user.create({
    data: {
      id: USER,
      username: USER,
      email: `${USER}@example.test`,
      timezone: "UTC",
      locale: "en",
    },
  });
  const session = await prisma().session.create({
    data: { userId: USER, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
});

function post(url: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost${url}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function asNeededMedication(): Promise<string> {
  const { POST } = await import("@/app/api/medications/route");
  const res = await POST(
    post("/api/medications", {
      name: "Ibuprofen",
      dose: "400 mg",
      asNeeded: true,
    }),
  );
  expect(res.status).toBe(201);
  const id = ((await res.json()) as { data: { id: string } }).data.id;
  expect(
    await prisma().medicationSchedule.count({ where: { medicationId: id } }),
  ).toBe(0);
  return id;
}

async function registerPack(medicationId: string, unitsTotal: number) {
  const { POST } = await import("@/app/api/medications/[id]/inventory/route");
  const res = await POST(
    post(`/api/medications/${medicationId}/inventory`, { unitsTotal }),
    { params: Promise.resolve({ id: medicationId }) },
  );
  expect(res.status).toBe(201);
}

async function take(medicationId: string) {
  const { POST } = await import("@/app/api/medications/[id]/intake/route");
  const res = await POST(
    post(`/api/medications/${medicationId}/intake`, { extraDose: true }),
    { params: Promise.resolve({ id: medicationId }) },
  );
  expect(res.status).toBe(201);
}

/** Tomorrow at the hour the warning goes out; the account lives in UTC. */
function warningHour(): Date {
  const at = new Date(Date.now() + 86_400_000);
  at.setUTCHours(MEDICATION_LOW_STOCK_LOCAL_HOUR, 0, 0, 0);
  return at;
}

/** One daily pass; answers the messages it sent. */
async function dailyPass(): Promise<string[]> {
  const sent: string[] = [];
  await runMedicationLowStockTick(prisma(), warningHour(), {
    dispatch: async (event) => {
      sent.push(event.message);
      return { dispatched: true } as never;
    },
  });
  return sent;
}

describe("low stock of an as-needed medication", () => {
  it("warns once at two doses, and again after a refill", async () => {
    const med = await asNeededMedication();
    await registerPack(med, 3);
    expect(await dailyPass()).toEqual([]);

    await take(med);
    const first = await dailyPass();
    expect(first).toHaveLength(1);
    expect(first[0]).toContain("Ibuprofen");
    expect(await dailyPass()).toEqual([]);

    // Refilled: quiet, and armed for the next time.
    await registerPack(med, 1);
    expect(await dailyPass()).toEqual([]);
    await prisma().medicationInventoryItem.updateMany({
      where: { medicationId: med },
      data: { unitsRemaining: 1 },
    });
    expect(await dailyPass()).toHaveLength(1);
  });

  it("stays silent for a medication without a plan that is not as-needed", async () => {
    const med = await prisma().medication.create({
      data: { userId: USER, name: "Mirrored", dose: "", asNeeded: false },
    });
    await registerPack(med.id, 1);
    expect(await dailyPass()).toEqual([]);
  });
});
