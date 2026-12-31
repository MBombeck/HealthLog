/**
 * #1952 follow-up — the readers the one active rule had not reached.
 *
 * On 8 December (Europe/Berlin) a self-hoster has a backfilled course that
 * ran 2 to 8 November (its switch never turned off) and, entered later, a
 * running course of the same drug. Beside them one course ended with "End
 * course" this morning.
 *
 *   - a Shortcut take by name books the running course, not the older ended
 *     one, and a name that only an ended course carries is not found;
 *   - the doses card counts only active medications;
 *   - the Coach's dose plan holds only active medications;
 *   - the emergency card drops the course ended this morning;
 *   - a pause set after a course ended marks no day in the day index and is
 *     no change in the visit preparation.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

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
vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchNotification: vi.fn().mockResolvedValue({
    dispatched: true,
    channelsAttempted: 1,
    channelsSucceeded: 1,
  }),
}));
vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: vi.fn(),
}));

const { POST: ingestRoute } = await import("@/app/api/ingest/medication/route");
const { buildMedsTodayBlock } = await import("@/lib/dashboard/meds-today");
const { getScheduledDosePlan } =
  await import("@/lib/medications/scheduled-doses");
const { loadEmergencyCard } = await import("@/lib/emergency-card/card-data");
const { loadDayIndex } = await import("@/lib/day/day-index");
const { loadSinceLastVisit } = await import("@/lib/day/visit-preparation");
const { hashToken } = await import("@/lib/auth/hmac");

const TZ = "Europe/Berlin";
const NOW = "2026-12-08T10:00:00.000Z";
const TODAY = "2026-12-08";
const RAW_TOKEN = `hlk_shortcut_${"0".repeat(48)}`;

const day = (key: string) => new Date(`${key}T00:00:00.000Z`);

async function makeUser(): Promise<string> {
  const prisma = getPrismaClient();
  const user = await prisma.user.create({
    data: {
      username: "active-rule",
      email: "active-rule@example.test",
      timezone: TZ,
      locale: "en",
    },
  });
  await prisma.apiToken.create({
    data: {
      userId: user.id,
      name: "shortcut",
      tokenHash: hashToken(RAW_TOKEN),
      permissions: ["*"],
      expiresAt: new Date("2099-01-01T00:00:00Z"),
    },
  });
  return user.id;
}

async function medication(
  userId: string,
  data: {
    name: string;
    startsOn: string;
    endsOn: string | null;
    endedAt?: Date;
    createdAt: Date;
  },
): Promise<string> {
  const med = await getPrismaClient().medication.create({
    data: {
      userId,
      name: data.name,
      dose: "500 mg",
      active: true,
      startsOn: day(data.startsOn),
      endsOn: data.endsOn ? day(data.endsOn) : null,
      endedAt: data.endedAt ?? null,
      createdAt: data.createdAt,
      schedules: {
        create: {
          windowStart: "08:00",
          windowEnd: "09:00",
          timesOfDay: ["08:00"],
          daysOfWeek: null,
          scheduleType: "SCHEDULED",
        },
      },
    },
  });
  return med.id;
}

/** The backfilled ended course, entered first, and the running one. */
async function seedSameName(userId: string) {
  return {
    ended: await medication(userId, {
      name: "Amoxicillin",
      startsOn: "2026-11-02",
      endsOn: "2026-11-08",
      createdAt: new Date("2026-11-20T10:00:00.000Z"),
    }),
    running: await medication(userId, {
      name: "Amoxicillin",
      startsOn: "2026-12-01",
      endsOn: "2026-12-20",
      createdAt: new Date("2026-12-01T10:00:00.000Z"),
    }),
  };
}

async function ingest(name: string, key: string) {
  return ingestRoute(
    new NextRequest("https://health.example/api/ingest/medication", {
      method: "POST",
      headers: {
        authorization: `Bearer ${RAW_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ medicationName: name, idempotencyKey: key }),
    }),
  );
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  cookieJar.clear();
  headerJar.clear();
  await truncateAllTables(getPrismaClient());
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a Shortcut take by name", () => {
  it("books the running course, not an older ended one of the same name", async () => {
    const userId = await makeUser();
    const { ended, running } = await seedSameName(userId);

    const res = await ingest("amoxicillin", "take-1");
    const body = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(201);
    expect(body.data.medicationId).toBe(running);

    const onEnded = await getPrismaClient().medicationIntakeEvent.count({
      where: { medicationId: ended, takenAt: { not: null } },
    });
    expect(onEnded).toBe(0);
  });

  it("finds nothing when only an ended course carries the name", async () => {
    const userId = await makeUser();
    await medication(userId, {
      name: "Fosfomycin",
      startsOn: "2026-11-05",
      endsOn: "2026-11-05",
      createdAt: new Date("2026-11-20T10:00:00.000Z"),
    });

    const res = await ingest("Fosfomycin", "take-2");
    expect(res.status).toBe(404);
    expect((await res.json()).meta?.errorCode).toBe(
      "ingest.medication.notFound",
    );
  });
});

describe("readers that answer whether a medication is active now", () => {
  it("count, plan and list only the active ones", async () => {
    const userId = await makeUser();
    const { running } = await seedSameName(userId);
    const endedThisMorning = await medication(userId, {
      name: "Ibuprofen",
      startsOn: "2026-12-01",
      endsOn: TODAY,
      endedAt: new Date("2026-12-08T08:30:00.000Z"),
      createdAt: new Date("2026-12-01T10:00:00.000Z"),
    });

    const block = await buildMedsTodayBlock(
      getPrismaClient(),
      userId,
      TZ,
      new Date(NOW),
    );
    expect(block.activeCount).toBe(1);

    const plan = await getScheduledDosePlan(userId);
    expect(plan).toEqual([{ name: "Amoxicillin", dose: 500 }]);

    const card = await loadEmergencyCard(userId, TODAY, ["MEDICATIONS"]);
    const listed = (card.medications ?? []).map((m) => m.name);
    expect(listed).toEqual(["Amoxicillin"]);
    expect(running).toBeTruthy();
    expect(endedThisMorning).toBeTruthy();
  });
});

describe("a pause set after its course ended", () => {
  const access = {
    readable: new Set(["medications"] as const),
    notShared: [],
    modules: {},
    moduleOff: [],
  } as unknown as Parameters<typeof loadDayIndex>[0]["access"];

  it("marks no day and is no change", async () => {
    const userId = await makeUser();
    const { ended } = await seedSameName(userId);
    // The running course's own dates fall in the window below; keep the
    // window to the ended course alone.
    await getPrismaClient().medication.deleteMany({
      where: { userId, id: { not: ended } },
    });
    await getPrismaClient().medicationPauseEra.create({
      data: {
        userId,
        medicationId: ended,
        pausedAt: new Date("2026-12-04T10:00:00.000Z"),
        resumedAt: new Date("2026-12-06T10:00:00.000Z"),
      },
    });

    const index = await loadDayIndex({
      recordId: userId,
      from: "2026-12-02",
      to: TODAY,
      access,
      tz: TZ,
    });
    expect(index.days).toEqual({});

    const visit = await loadSinceLastVisit({
      recordId: userId,
      access,
      tz: TZ,
      today: TODAY,
      from: "2026-12-02",
      to: TODAY,
    });
    expect(
      visit.changes.filter(
        (c) => c.kind === "pauseStart" || c.kind === "pauseEnd",
      ),
    ).toEqual([]);
  });

  it("is still marked while the course runs", async () => {
    const userId = await makeUser();
    const { running } = await seedSameName(userId);
    await getPrismaClient().medicationPauseEra.create({
      data: {
        userId,
        medicationId: running,
        pausedAt: new Date("2026-12-04T10:00:00.000Z"),
        resumedAt: new Date("2026-12-06T10:00:00.000Z"),
      },
    });

    const index = await loadDayIndex({
      recordId: userId,
      from: "2026-12-03",
      to: "2026-12-07",
      access,
      tz: TZ,
    });
    expect(index.days["2026-12-04"]).toContain("medications");
    expect(index.days["2026-12-06"]).toContain("medications");

    const visit = await loadSinceLastVisit({
      recordId: userId,
      access,
      tz: TZ,
      today: TODAY,
      from: "2026-12-03",
      to: "2026-12-07",
    });
    expect(
      visit.changes
        .filter((c) => c.kind === "pauseStart" || c.kind === "pauseEnd")
        .map((c) => [c.kind, c.date]),
    ).toEqual([
      ["pauseStart", "2026-12-04"],
      ["pauseEnd", "2026-12-06"],
    ]);
  });
});
