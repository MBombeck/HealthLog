/**
 * The admin's look at today's doses: it reads, it sends nothing, and it names
 * nobody's medication. The worker sends the reminders. A second sender behind
 * a button once reached every account on the instance.
 *
 * Mutation check: drop the `userId` spread from the route's `where` and the
 * second case fails on the filter it no longer carries.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

import { readSource } from "@/__tests__/helpers/source-files";

vi.mock("@/lib/api-handler", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/api-handler")>(
      "@/lib/api-handler",
    );
  return {
    ...actual,
    apiHandler: <T extends (...args: unknown[]) => Promise<Response>>(
      h: T,
    ): T => h,
    requireAdmin: vi.fn(),
  };
});

vi.mock("@/lib/logging/context", () => ({
  annotate: vi.fn(),
  getEvent: vi.fn(() => null),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    appSettings: { findUnique: vi.fn() },
    medication: { findMany: vi.fn() },
    medicationIntakeEvent: { count: vi.fn() },
  },
}));

const dispatchNotification = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notifications/dispatcher", () => ({ dispatchNotification }));

import { POST } from "../route";
import { requireAdmin } from "@/lib/api-handler";
import { prisma } from "@/lib/db";

const ADMIN_CTX = {
  authMethod: "cookie" as const,
  session: { id: "s1", expiresAt: new Date(Date.now() + 3_600_000) },
  user: { id: "admin-1", username: "admin", role: "ADMIN" } as never,
};

const URL_ = "http://localhost/api/admin/notifications/reminder-check";

/** The admin console's own call: no body, no content-type. */
function bare(): NextRequest {
  return new NextRequest(URL_, { method: "POST" });
}

function withBody(body: unknown): NextRequest {
  return new NextRequest(URL_, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function whereOfLastFindMany(): Record<string, unknown> {
  const call = vi.mocked(prisma.medication.findMany).mock.calls.at(-1);
  return (call?.[0] as { where: Record<string, unknown> }).where;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireAdmin).mockResolvedValue(ADMIN_CTX);
  vi.mocked(prisma.appSettings.findUnique).mockResolvedValue({
    reminderMissedMinutes: 240,
  } as never);
  vi.mocked(prisma.medication.findMany).mockResolvedValue([] as never);
  vi.mocked(prisma.medicationIntakeEvent.count).mockResolvedValue(0 as never);
});

describe("POST /api/admin/notifications/reminder-check", () => {
  it("covers the whole instance when no account is named", async () => {
    const res = await POST(bare());
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { scoped: boolean } };
    expect(json.data.scoped).toBe(false);
    expect(whereOfLastFindMany()).toEqual({ active: true, trackIntake: true });
  });

  it("narrows the check to the named account", async () => {
    const res = await POST(withBody({ userId: "cku0mock0account0id" }));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { scoped: boolean } };
    expect(json.data.scoped).toBe(true);
    expect(whereOfLastFindMany()).toEqual({
      active: true,
      trackIntake: true,
      userId: "cku0mock0account0id",
    });
  });

  it("refuses an unknown body key rather than reading everything", async () => {
    const res = await POST(withBody({ userid: "cku0mock0account0id" }));
    expect(res.status).toBe(422);
    expect(prisma.medication.findMany).not.toHaveBeenCalled();
  });

  it("refuses an account selector that is not an id", async () => {
    const res = await POST(withBody({ userId: "../../etc/passwd" }));
    expect(res.status).toBe(422);
    expect(prisma.medication.findMany).not.toHaveBeenCalled();
  });

  it("sends nothing for a missed dose and names neither medication nor dose", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-17T20:00Z") });
    const missed = {
      id: "med-1",
      userId: "owner-1",
      name: "Sertraline",
      dose: "50 mg",
      notificationsEnabled: true,
      schedules: [
        {
          windowStart: "08:00",
          windowEnd: "09:00",
          daysOfWeek: null,
          dose: null,
        },
      ],
      user: { id: "owner-1", username: "robin", timezone: "UTC" },
    };
    vi.mocked(prisma.medication.findMany).mockResolvedValue([
      missed as unknown as Awaited<
        ReturnType<typeof prisma.medication.findMany>
      >[number],
    ]);
    const res = await POST(bare());
    vi.useRealTimers();
    const text = await res.text();
    expect(JSON.parse(text).data.medications).toMatchObject([
      { id: "med-1", user: "robin", schedules: [{ status: "missed" }] },
    ]);
    expect(text).not.toMatch(/Sertraline|50 mg/);
    expect(dispatchNotification).not.toHaveBeenCalled();
    // Nor does the file hold a way to send.
    expect(
      readSource(
        "src/app/api/admin/notifications/reminder-check/route.ts",
        "adminReminderCheckSchema.safeParse(",
      ),
    ).not.toMatch(/from "@\/lib\/(?:notifications|jobs|telegram)/);
  });
});
