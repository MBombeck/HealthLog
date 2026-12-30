/**
 * #1952 — a medication whose end date has passed is not active, on every
 * surface, and a pause on it is not an ongoing one.
 *
 * Replays the backfill: on 8 December (Europe/Berlin) a self-hoster enters a
 * daily course that ran 2 to 8 November, and a single dose on 5 November,
 * through the shipped create route. Beside them a daily course that ends
 * today and one still running.
 *
 *   - the list read serves the past course ENDED, and by the one rule
 *     (`isMedicationActive`) it is inactive, as is the past single dose;
 *     the course ending today and the running one stay active;
 *   - the MCP schedule lists only the active ones;
 *   - switching the ended course off records no pause (no "paused since
 *     today", no pause era), while a running course still pauses;
 *   - the timeline reads a pause left open on the ended course up to its
 *     last day, and drops a pause set after it ended (what pressing Pause on
 *     the still-"active" course used to write).
 *
 * Every row is written before the read, so the reads also prove an existing
 * row is corrected at read time, with no migration.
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

const { GET: listRoute, POST: createRoute } =
  await import("@/app/api/medications/route");
const { PUT: updateRoute } = await import("@/app/api/medications/[id]/route");
const { getMedicationScheduleTool } =
  await import("@/lib/mcp/tools/get-medication-schedule");
const { LANE_READERS } = await import("@/lib/timeline/lanes");
const { isMedicationActive } =
  await import("@/lib/medications/medication-active");

const TZ = "Europe/Berlin";
const NOW = "2026-12-08T10:00:00.000Z";
const DAILY = [{ windowStart: "08:00", windowEnd: "09:00" }];

function req(method: string, path: string, body?: unknown) {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function makeUser(): Promise<string> {
  const prisma = getPrismaClient();
  const user = await prisma.user.create({
    data: {
      username: "past-end",
      email: "past-end@example.test",
      timezone: TZ,
      locale: "en",
    },
  });
  const session = await prisma.session.create({
    data: { userId: user.id, expiresAt: new Date("2030-01-01T00:00:00.000Z") },
  });
  cookieJar.set("healthlog_session", session.id);
  return user.id;
}

async function create(body: Record<string, unknown>): Promise<string> {
  const res = await createRoute(req("POST", "/api/medications", body));
  const json = await res.json();
  expect(res.status, JSON.stringify(json)).toBe(201);
  return (json.data as { id: string }).id;
}

interface ListRow {
  id: string;
  active: boolean;
  courseStatus: "UPCOMING" | "CURRENT" | "ENDED";
}

async function list(): Promise<ListRow[]> {
  const res = await listRoute(
    new NextRequest("http://localhost/api/medications"),
  );
  return (await res.json()).data as ListRow[];
}

async function seedFour() {
  return {
    pastDaily: await create({
      name: "Amoxicillin",
      dose: "500 mg",
      startsOn: "2026-11-02",
      endsOn: "2026-11-08",
      schedules: DAILY,
    }),
    pastSingle: await create({
      name: "Fosfomycin",
      dose: "3 g",
      oneShot: true,
      startsOn: "2026-11-05",
      schedules: DAILY,
    }),
    endsToday: await create({
      name: "Ibuprofen",
      dose: "400 mg",
      startsOn: "2026-12-01",
      endsOn: "2026-12-08",
      schedules: DAILY,
    }),
    running: await create({
      name: "Ramipril",
      dose: "5 mg",
      startsOn: "2026-12-01",
      endsOn: "2026-12-20",
      schedules: DAILY,
    }),
  };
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

describe("a medication whose end date has passed (#1952)", () => {
  it("reads inactive on the list, and the ones ending today or later stay active", async () => {
    await makeUser();
    const ids = await seedFour();

    const rows = new Map((await list()).map((r) => [r.id, r]));
    const activeById = (id: string) => isMedicationActive(rows.get(id)!);

    expect(rows.get(ids.pastDaily)?.courseStatus).toBe("ENDED");
    expect(activeById(ids.pastDaily)).toBe(false);
    expect(activeById(ids.pastSingle)).toBe(false);
    expect(rows.get(ids.endsToday)?.courseStatus).toBe("CURRENT");
    expect(activeById(ids.endsToday)).toBe(true);
    expect(activeById(ids.running)).toBe(true);
  });

  it("is not listed by the MCP schedule", async () => {
    const userId = await makeUser();
    const ids = await seedFour();

    const out = (await getMedicationScheduleTool.run(
      {
        userId,
        tokenId: "t",
        scopes: ["*"],
        binding: `${userId}:t`,
        canRead: true,
        canWrite: false,
      },
      {},
    )) as { medications: Array<{ id: string }> };
    const listed = out.medications.map((m) => m.id).sort();

    expect(listed).toEqual(
      [`med:${ids.endsToday}`, `med:${ids.running}`].sort(),
    );
  });
});

describe("a pause on a medication whose course is over (#1952)", () => {
  const frame = (userId: string) => ({
    userId,
    tz: TZ,
    access: {} as Parameters<typeof LANE_READERS.medications>[0]["access"],
  });
  type Item = { id: string; kind: string; group: string | null } & Record<
    string,
    unknown
  >;
  const pausesOf = async (userId: string, medicationId: string) =>
    ((await LANE_READERS.medications(frame(userId))).items as Item[]).filter(
      (i) => i.kind === "pause" && i.group === medicationId,
    );

  it("is not recorded when the switch goes off after the course ended", async () => {
    const userId = await makeUser();
    const { pastDaily, running } = await seedFour();
    const prisma = getPrismaClient();

    for (const id of [pastDaily, running]) {
      const res = await updateRoute(
        req("PUT", `/api/medications/${id}`, { active: false }),
        { params: Promise.resolve({ id }) },
      );
      expect(res.status).toBe(200);
    }

    // The ended course: no "paused since today", no pause era, nothing drawn.
    const ended = await prisma.medication.findUniqueOrThrow({
      where: { id: pastDaily },
      select: { pausedAt: true },
    });
    expect(ended.pausedAt).toBeNull();
    expect(
      await prisma.medicationPauseEra.count({
        where: { medicationId: pastDaily },
      }),
    ).toBe(0);
    expect(await pausesOf(userId, pastDaily)).toEqual([]);

    // A running course still pauses from now.
    const paused = await prisma.medication.findUniqueOrThrow({
      where: { id: running },
      select: { pausedAt: true },
    });
    expect(paused.pausedAt?.toISOString()).toBe(NOW);
    expect(
      await prisma.medicationPauseEra.count({
        where: { medicationId: running, resumedAt: null },
      }),
    ).toBe(1);
  });

  it("is not drawn when one was set after the course ended", async () => {
    const userId = await makeUser();
    const { pastDaily } = await seedFour();
    await getPrismaClient().medicationPauseEra.create({
      data: {
        userId,
        medicationId: pastDaily,
        pausedAt: new Date("2026-12-01T10:00:00.000Z"),
      },
    });

    expect(await pausesOf(userId, pastDaily)).toEqual([]);
  });

  it("left open inside the course, runs to the course's last day", async () => {
    const userId = await makeUser();
    const { pastDaily, running } = await seedFour();
    const prisma = getPrismaClient();
    await prisma.medicationPauseEra.create({
      data: {
        userId,
        medicationId: pastDaily,
        pausedAt: new Date("2026-11-05T10:00:00.000Z"),
      },
    });
    // On a course still running an open pause stays open.
    await prisma.medicationPauseEra.create({
      data: {
        userId,
        medicationId: running,
        pausedAt: new Date("2026-12-05T10:00:00.000Z"),
      },
    });

    const [ended] = await pausesOf(userId, pastDaily);
    expect(ended).toMatchObject({
      start: "2026-11-05",
      end: "2026-11-08",
      open: false,
    });
    const [ongoing] = await pausesOf(userId, running);
    expect(ongoing).toMatchObject({
      start: "2026-12-05",
      end: null,
      open: true,
    });
  });
});
