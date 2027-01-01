/**
 * The admin's look at today's doses: it reads, it sends nothing, and it names
 * nobody's medication. The worker sends the reminders. A second sender behind
 * a button once reached every account on the instance.
 */
import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";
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
    medication: { findFirst: vi.fn(), findMany: vi.fn() },
    medicationIntakeEvent: {
      count: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
  },
}));

vi.mock("@/lib/modules/gate", () => ({
  isModuleEnabled: vi.fn(async () => true),
}));

const dispatchNotification = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notifications/dispatcher", () => ({ dispatchNotification }));

import { POST } from "../route";
import { requireAdmin } from "@/lib/api-handler";
import { prisma } from "@/lib/db";
import { isModuleEnabled } from "@/lib/modules/gate";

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
  vi.mocked(prisma.medicationIntakeEvent.findFirst).mockResolvedValue(null);
  // The dose ledger reads again the medication the sweep is at.
  vi.mocked(prisma.medication.findFirst).mockImplementation(
    (async () =>
      (await prisma.medication.findMany({}))[0] ??
      null) as unknown as typeof prisma.medication.findFirst,
  );
  vi.mocked(prisma.medicationIntakeEvent.count).mockResolvedValue(0 as never);
});

afterEach(() => {
  vi.useRealTimers();
});

/** The columns the sweep reads, as the rows a `findMany` answers with. */
function rows<Find extends (...args: never[]) => unknown>(
  partial: object[],
): Awaited<ReturnType<Find>> {
  return partial as Awaited<ReturnType<Find>>;
}

describe("the sweep reads a dose's own state", () => {
  /** Monday 2026-06-15, 08:00, once a week. */
  const weekly = {
    id: "med-1",
    userId: "u1",
    name: "Weekly",
    dose: "1",
    active: true,
    trackIntake: true,
    autoMarkTaken: false,
    notificationsEnabled: true,
    startsOn: null,
    endsOn: null,
    endedAt: null,
    oneShot: false,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    snoozedUntil: null,
    snooze: null,
    scheduleRevisions: [],
    pauseEras: [],
    schedules: [
      {
        id: "s1",
        windowStart: "08:00",
        windowEnd: "09:00",
        timesOfDay: ["08:00"],
        daysOfWeek: null,
        rrule: "FREQ=WEEKLY;BYDAY=MO",
        rollingIntervalDays: null,
        reminderGraceMinutes: null,
        scheduleType: "SCHEDULED",
        doseWindows: null,
        dose: null,
      },
    ],
    user: {
      id: "u1",
      username: "kim",
      timezone: "UTC",
      locale: "en",
      timeFormat: "AUTO",
      dateFormat: "AUTO",
    },
  };

  async function sweepAt(iso: string) {
    vi.useFakeTimers({ now: new Date(iso), toFake: ["Date"] });
    dispatchNotification.mockClear();
    const res = await POST(bare());
    const json = (await res.json()) as {
      data: { medications: { schedules: { status: string }[] }[] };
    };
    return {
      status: json.data.medications[0].schedules.map((s) => s.status),
      sent: dispatchNotification.mock.calls,
    };
  }

  beforeEach(() => {
    vi.mocked(prisma.medication.findMany).mockResolvedValue(
      rows<typeof prisma.medication.findMany>([weekly]),
    );
    vi.mocked(prisma.medicationIntakeEvent.findMany).mockResolvedValue([]);
  });

  it("calls a weekly dose missed when it is, not five hours after its time", async () => {
    expect(await sweepAt("2026-06-15T15:00:00Z")).toEqual({
      status: ["open"],
      sent: [],
    });
    expect(await sweepAt("2026-06-17T15:00:00Z")).toEqual({
      status: ["threshold"],
      sent: [],
    });
    expect(await sweepAt("2026-06-21T15:00:00Z")).toEqual({
      status: ["skipped"],
      sent: [],
    });
  });

  it("words the result in the admin's language", async () => {
    vi.useFakeTimers({
      now: new Date("2026-06-17T15:00:00Z"),
      toFake: ["Date"],
    });
    const read = async (language: string) => {
      const res = await POST(
        new NextRequest(URL_, {
          method: "POST",
          headers: { cookie: `healthlog-locale=${language}` },
        }),
      );
      const { data } = (await res.json()) as {
        data: {
          message: string;
          medications: { schedules: { days: string; label: string }[] }[];
        };
      };
      const [{ days, label }] = data.medications[0].schedules;
      return [data.message, days, label];
    };
    expect(await read("en")).toEqual([
      "Reminder check completed",
      // A weekly plan is not every day.
      "",
      "Overdue, 31\u00a0hr",
    ]);
    expect(await read("fr")).toEqual([
      "Vérification des rappels terminée",
      "",
      "En retard, 31\u00a0h",
    ]);
  });

  it("reminds nobody of a dose already taken", async () => {
    vi.mocked(prisma.medicationIntakeEvent.findMany).mockResolvedValue(
      rows<typeof prisma.medicationIntakeEvent.findMany>([
        {
          scheduledFor: new Date("2026-06-15T08:00:00Z"),
          takenAt: new Date("2026-06-15T09:00:00Z"),
          skipped: false,
          attributionSource: "AUTO",
          updatedAt: new Date("2026-06-15T09:00:00Z"),
        },
      ]),
    );
    // Answered: neither reminded nor listed as overdue.
    expect(await sweepAt("2026-06-17T15:00:00Z")).toEqual({
      status: ["skipped"],
      sent: [],
    });
  });

  /** One medication, `overrides` over the weekly one. */
  function sweepOf(overrides: object) {
    vi.mocked(prisma.medication.findMany).mockResolvedValue(
      rows<typeof prisma.medication.findMany>([{ ...weekly, ...overrides }]),
    );
    return sweepAt("2026-06-17T15:00:00Z");
  }

  it("leaves out a dose whose time had passed when the medication was added", async () => {
    expect(
      await sweepOf({ createdAt: new Date("2026-06-15T10:00:00Z") }),
    ).toEqual({ status: ["skipped"], sent: [] });
  });

  it("shows a dose a running snooze holds as overdue all the same", async () => {
    expect(
      await sweepOf({
        snoozedUntil: new Date("2026-06-17T16:00:00Z"),
        snooze: { snoozedAt: new Date("2026-06-17T14:50:00Z") },
      }),
    ).toEqual({ status: ["threshold"], sent: [] });
  });

  it("names neither medication nor dose, and holds no way to send", async () => {
    vi.useFakeTimers({
      now: new Date("2026-06-17T15:00:00Z"),
      toFake: ["Date"],
    });
    vi.mocked(prisma.medication.findMany).mockResolvedValue(
      rows<typeof prisma.medication.findMany>([
        { ...weekly, name: "Sertraline", dose: "50 mg" },
      ]),
    );
    const text = await (await POST(bare())).text();
    expect(JSON.parse(text).data.medications).toMatchObject([
      { id: "med-1", user: "kim", schedules: [{ status: "threshold" }] },
    ]);
    expect(text).not.toMatch(/Sertraline|50 mg/);
    expect(dispatchNotification).not.toHaveBeenCalled();
    expect(
      readSource(
        "src/app/api/admin/notifications/reminder-check/route.ts",
        "adminReminderCheckSchema.safeParse(",
      ),
    ).not.toMatch(
      /from "@\/lib\/(?:notifications|jobs\/(?!reminder-phases")|telegram)/,
    );
  });

  it("leaves out a person whose Medications module is off", async () => {
    vi.mocked(isModuleEnabled).mockResolvedValueOnce(false);
    const res = await POST(bare());
    const { data } = (await res.json()) as { data: { medications: unknown[] } };
    expect(data.medications).toEqual([]);
    expect(isModuleEnabled).toHaveBeenCalledWith("u1", "medications");
  });
});

describe("POST /api/admin/notifications/reminder-check", () => {
  it("covers the whole instance when no account is named", async () => {
    const res = await POST(bare());
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { scoped: boolean } };
    expect(json.data.scoped).toBe(false);
    // The worker's own selection.
    expect(whereOfLastFindMany()).toEqual({
      active: true,
      asNeeded: false,
      trackIntake: true,
      user: { deletionRequestedAt: null },
    });
  });

  it("narrows the check to the named account", async () => {
    const res = await POST(withBody({ userId: "cku0mock0account0id" }));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { scoped: boolean } };
    expect(json.data.scoped).toBe(true);
    expect(whereOfLastFindMany()).toEqual({
      active: true,
      asNeeded: false,
      trackIntake: true,
      user: { deletionRequestedAt: null },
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
});
