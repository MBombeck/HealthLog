/**
 * The push that tells a phone "this dose was recorded elsewhere" names the
 * slot the dose answers, on every write path. The phone withdraws the reminder
 * of the slot it names. It got the stored time of the row instead: a weekly
 * dose taken at 07:40 for 09:00 left the 09:00 reminder in place, and an
 * additional take beside an open dose could silence that dose.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.API_TOKEN_HMAC_KEY ??=
  "test-hmac-key-recorded-dose-slot-ingest-32-bytes-min-123456";

const push = vi.hoisted(() => ({
  sent: [] as { collapseId?: string; payload: Record<string, unknown> }[],
}));
vi.mock("@/lib/notifications/senders/apns", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/notifications/senders/apns")
  >()),
  loadApnsConfig: () => ({ bundleId: "test.healthlog.ios" }),
  sendApnsRawPush: async (push_: (typeof push.sent)[number]) => {
    push.sent.push(push_);
    return { ok: true, status: 200 };
  },
}));

import { callRoute, type HttpMethod } from "../kit/call-route";
import { makeSession, makeToken, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const { namedDoseOf } = await import("@/lib/telegram-dose-button");
const { markMedicationSkipped, markMedicationTaken } =
  await import("@/lib/telegram-dose-writes");

const TZ = "Europe/Berlin";
/** A local time in July 2026. */
const at = (time: string, day = 22) =>
  new Date(`2026-07-${String(day).padStart(2, "0")}T${time}:00+02:00`);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
  push.sent.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

async function setUp(rollingIntervalDays: number | null) {
  const prisma = getPrismaClient();
  vi.setSystemTime(at("06:00"));
  const user = await makeUser({ timezone: TZ });
  const auth = await makeSession(user);
  const { id } = await prisma.medication.create({
    data: {
      userId: user.id,
      name: "Named",
      dose: "1",
      startsOn: new Date("2026-07-14T00:00:00Z"),
      createdAt: at("00:00", 14),
      schedules: {
        create: {
          windowStart: "09:00",
          windowEnd: "09:00",
          timesOfDay: ["09:00"],
          rollingIntervalDays,
        },
      },
      // Everything up to yesterday is taken; today's 09:00 is the open dose.
      intakeEvents: {
        create: (rollingIntervalDays ? [15] : [20, 21]).map((day) => ({
          userId: user.id,
          scheduledFor: at("09:00", day),
          takenAt: at("09:00", day),
        })),
      },
    },
  });
  await prisma.device.create({
    data: {
      userId: user.id,
      token: "phone",
      platform: "ios",
      apnsToken: "ab".repeat(32),
      apnsEnvironment: "sandbox",
      bundleId: "test.healthlog.ios",
    },
  });
  await prisma.notificationChannel.create({
    data: {
      userId: user.id,
      type: "APNS",
      enabled: true,
      config: "",
      preferences: {
        create: { eventType: "MEDICATION_INTAKE_RECORDED", enabled: true },
      },
    },
  });
  const call = async (
    handler: Parameters<typeof callRoute>[0],
    method: HttpMethod,
    route: string,
    body?: unknown,
    more: Partial<Parameters<typeof callRoute>[1]> = {},
  ) => {
    const answer = await callRoute<Record<string, unknown>>(handler, {
      method,
      route,
      auth,
      body,
      params: route.includes("{id}") ? { id } : {},
      ...more,
    });
    expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
    return answer.data;
  };
  const rows = () =>
    prisma.medicationIntakeEvent.findMany({
      where: { medicationId: id, deletedAt: null },
      orderBy: { updatedAt: "desc" },
    });
  /** Today's dose as recorded: the row the pushes are about. */
  const recorded = async () =>
    (await rows()).find(
      (r) => (r.takenAt ?? r.scheduledFor) > at("00:00") && r.takenAt,
    ) ?? (await rows()).find((r) => r.skipped);
  return { userId: user.id, user, id, call, rows, recorded };
}
type World = Awaited<ReturnType<typeof setUp>>;

/** The confirmations sent, once the two-second window has passed. */
async function pushes() {
  await new Promise((done) => setTimeout(done, 2_600));
  return push.sent
    .filter((p) => p.payload.eventType === "MEDICATION_INTAKE_RECORDED")
    .map(({ payload }) => ({
      outcome: payload.outcome,
      slot: payload.slotInstant,
      intakeId: payload.intakeId,
    }));
}

const intakeRoute = () => import("@/app/api/medications/[id]/intake/route");
const eventRoute = () =>
  import("@/app/api/medications/[id]/intake/[eventId]/route");

/** The row the today list shows for the open dose. */
async function todayRow({ call }: World) {
  const { GET } = await import("@/app/api/medications/intake/route");
  const rows = (await call(GET, "GET", "/api/medications/intake", undefined, {
    query: { scope: "today" },
  })) as unknown as { id: string; status: string }[];
  return rows.find((r) => r.status === "pending")!.id;
}

/** The doses the today list asks for. */
async function openToday({ call }: World) {
  const { GET } = await import("@/app/api/medications/intake/route");
  const rows = (await call(GET, "GET", "/api/medications/intake", undefined, {
    query: { scope: "today" },
  })) as unknown as { scheduledAt: string; status: string }[];
  return rows
    .filter((r) => r.status === "pending")
    .map((r) => new Date(r.scheduledAt).toISOString())
    .sort();
}

/** A dose event the phone reads from Apple Health, for no dose of the plan. */
async function fromAppleHealth({ call, id }: World) {
  await getPrismaClient().medication.update({
    where: { id },
    data: { externalSource: "APPLE_HEALTH", externalId: "health-1" },
  });
  const { POST } = await import("@/app/api/medications/intake/bulk/route");
  return call(POST, "POST", "/api/medications/intake/bulk", {
    entries: [
      {
        medicationId: id,
        takenAt: new Date().toISOString(),
        source: "APPLE_HEALTH",
        externalId: "health-dose-1",
      },
    ],
  });
}

const TAKES: Record<string, (w: World) => Promise<unknown>> = {
  "the medication page": async ({ call }) =>
    call((await intakeRoute()).POST, "POST", "/api/medications/{id}/intake", {
      skipped: false,
      takenAt: new Date().toISOString(),
    }),
  "the today list": async (w) => {
    const { POST } = await import("@/app/api/medications/intake/route");
    return w.call(POST, "POST", "/api/medications/intake", {
      intakeId: await todayRow(w),
      status: "taken",
    });
  },
  "an ingest token": async ({ call, user, id }) => {
    const { POST } = await import("@/app/api/ingest/medication/route");
    const auth = await makeToken(user, {
      permissions: ["medication:ingest", `medication:${id}:ingest`],
    });
    return call(
      POST,
      "POST",
      "/api/ingest/medication",
      { medicationName: "Named", idempotencyKey: "box-1" },
      { auth },
    );
  },
  "a phone's batch": async ({ call, id }) => {
    const { POST } = await import("@/app/api/medications/intake/bulk/route");
    return call(POST, "POST", "/api/medications/intake/bulk", {
      entries: [
        {
          medicationId: id,
          takenAt: new Date().toISOString(),
          idempotencyKey: "0d6c0d6e-7f1c-4a90-8b1e-9d530a6f5e2b",
        },
      ],
    });
  },
  Telegram: ({ userId, id }) =>
    markMedicationTaken(userId, id, "tg-1", "en", TZ),
};

const SKIPS: Record<string, (w: World) => Promise<unknown>> = {
  "the medication page": async ({ call }) =>
    call((await intakeRoute()).POST, "POST", "/api/medications/{id}/intake", {
      skipped: true,
      scheduledFor: new Date().toISOString(),
    }),
  "the today list": async (w) => {
    const { POST } = await import("@/app/api/medications/intake/route");
    return w.call(POST, "POST", "/api/medications/intake", {
      intakeId: await todayRow(w),
      status: "skipped",
    });
  },
  "a phone's batch": async ({ call, id }) => {
    const { POST } = await import("@/app/api/medications/intake/bulk/route");
    return call(POST, "POST", "/api/medications/intake/bulk", {
      entries: [
        {
          medicationId: id,
          skipped: true,
          scheduledFor: new Date().toISOString(),
          idempotencyKey: "0d6c0d6e-7f1c-4a90-8b1e-9d530a6f5e2c",
        },
      ],
    });
  },
  Telegram: ({ userId, id }) =>
    markMedicationSkipped({
      userId,
      userTz: TZ,
      medicationId: id,
      tap: {
        chatId: "1",
        messageId: 1,
        dose: namedDoseOf(at("09:00"), TZ),
      },
    }),
};

const UNDOS: Record<string, (w: World, id: string) => Promise<unknown>> = {
  "deleting it": async ({ call, id }, eventId) =>
    call(
      (await eventRoute()).DELETE,
      "DELETE",
      "/api/medications/{id}/intake/{eventId}",
      undefined,
      { params: { id, eventId } },
    ),
  "deleting several": async ({ call }, eventId) => {
    const { POST } =
      await import("@/app/api/medications/[id]/intake/bulk-delete/route");
    return call(POST, "POST", "/api/medications/{id}/intake/bulk-delete", {
      eventIds: [eventId],
    });
  },
  "purging the history": async ({ call }) => {
    const { DELETE } =
      await import("@/app/api/medications/[id]/intake/purge/route");
    return call(DELETE, "DELETE", "/api/medications/{id}/intake/purge");
  },
};

const nineOClock = at("09:00").toISOString();

describe.each([
  // A purge takes last week's dose too, so the weekly plan starts over.
  ["weekly", 7, ["deleting it", "deleting several"]],
  ["daily", null, Object.keys(UNDOS)],
] as const)("a %s dose taken and undone", (_, days, ways) => {
  it.each(ways)("by %s reminds again", async (way) => {
    const world = await setUp(days);
    vi.setSystemTime(at("08:20"));
    await TAKES["the medication page"]!(world);
    const { id: intakeId } = (await world.recorded())!;
    await UNDOS[way]!(world, intakeId);
    // The last state wins inside the window, and it replaces the first one.
    const ofThisDose = (await pushes()).filter((p) => p.slot === nineOClock);
    expect(ofThisDose.at(-1)).toEqual({
      outcome: "reopened",
      slot: nineOClock,
      intakeId,
    });
    expect(
      new Set(
        push.sent
          .filter((p) => JSON.stringify(p.payload).includes(nineOClock))
          .map((p) => p.collapseId),
      ).size,
    ).toBe(1);
  });
});

describe("a weekly dose counted from the last one", () => {
  describe.each(["07:40", "10:20"])("recorded at %s", (time) => {
    it.each(Object.entries(TAKES))("taken by %s", async (_, take) => {
      const world = await setUp(7);
      vi.setSystemTime(at(time));
      await take(world);
      expect(await pushes()).toEqual([
        {
          outcome: "taken",
          slot: nineOClock,
          intakeId: (await world.recorded())!.id,
        },
      ]);
    });
  });

  // The weekly dose is near enough to be taken early, the evening one nearer.
  describe.each([
    ["ninety minutes late", at("22:30", 21), 21],
    ["after midnight", at("00:20"), 21],
    ["the weekly one overdue", at("22:30"), 22],
  ])("leaves the evening's daily dose its take, %s", (_, now, evening) => {
    const ways = Object.entries(TAKES).filter(
      ([by]) => by !== "the today list",
    );
    it.each(ways)("by %s", async (_, take) => {
      const world = await setUp(7);
      const prisma = getPrismaClient();
      await prisma.medicationSchedule.create({
        data: {
          medicationId: world.id,
          windowStart: "21:00",
          windowEnd: "21:00",
          timesOfDay: ["21:00"],
        },
      });
      await prisma.medicationIntakeEvent.createMany({
        data: [15, 16, 17, 18, 19, 20, 21]
          .filter((day) => day < evening)
          .map((day) => ({
            userId: world.userId,
            medicationId: world.id,
            scheduledFor: at("21:00", day),
            takenAt: at("21:05", day),
          })),
      });
      vi.setSystemTime(now);
      await take(world);
      expect(await pushes()).toMatchObject([
        { outcome: "taken", slot: at("21:00", evening).toISOString() },
      ]);
      expect(
        await prisma.medicationIntakeEvent.count({
          where: {
            medicationId: world.id,
            scheduledFor: at("21:00", evening),
            takenAt: { not: null },
          },
        }),
      ).toBe(1);
    });
  });

  // The other dose is taken on its minute; the next record names none.
  describe.each([
    ["minutes after a daily one", "08:00", 1, at("08:10"), true],
    [
      "the evening before, after a daily one",
      "21:00",
      1,
      at("23:30", 21),
      false,
    ],
    ["minutes after one every three days", "08:00", 3, at("08:10"), true],
    [
      "the evening before, after one every three days",
      "21:00",
      3,
      at("23:30", 21),
      false,
    ],
  ])("beside another plan, %s", (_, time, every, now, weeklyToo) => {
    const records: [string, (w: World) => Promise<unknown>, boolean][] = [
      ...Object.entries(TAKES)
        .filter(([by]) => by !== "the today list")
        .map(([by, take]): [string, typeof take, boolean] => [
          by,
          take,
          weeklyToo,
        ]),
      ["Apple Health, the same dose again", fromAppleHealth, false],
    ];
    it.each(records)("by %s", async (_, take, isTheWeekly) => {
      const world = await setUp(7);
      const prisma = getPrismaClient();
      const last = at(time) < now ? 22 : 21;
      const days = [6, 5, 4, 3, 2, 1, 0]
        .filter((back) => back % every === 0)
        .map((back) => last - back);
      await prisma.medicationSchedule.create({
        data: {
          medicationId: world.id,
          windowStart: time,
          windowEnd: time,
          timesOfDay: [time],
          rollingIntervalDays: every === 1 ? null : every,
        },
      });
      await prisma.medicationIntakeEvent.createMany({
        data: days.map((day) => ({
          userId: world.userId,
          medicationId: world.id,
          scheduledFor: at(time, day),
          takenAt: at(time, day),
        })),
      });
      vi.setSystemTime(now);
      await take(world);
      vi.setSystemTime(at("09:20"));
      expect((await openToday(world)).includes(nineOClock)).toBe(!isTheWeekly);
      // The dose before keeps its own take.
      expect(
        await prisma.medicationIntakeEvent.findFirst({
          where: {
            medicationId: world.id,
            scheduledFor: at(time, days.at(-1)!),
          },
          select: { takenAt: true },
        }),
      ).toEqual({ takenAt: at(time, days.at(-1)!) });
    });
  });

  it("stays open beside a take of the evening before, until that names it", async () => {
    // Tomorrow's 06:00 is nearer: which dose was meant is the person's to say.
    const world = await setUp(7);
    const prisma = getPrismaClient();
    await prisma.medicationSchedule.create({
      data: {
        medicationId: world.id,
        windowStart: "06:00",
        windowEnd: "06:00",
        timesOfDay: ["06:00"],
      },
    });
    await prisma.medicationIntakeEvent.createMany({
      data: [15, 16, 17, 18, 19, 20, 21].map((day) => ({
        userId: world.userId,
        medicationId: world.id,
        scheduledFor: at("06:00", day),
        takenAt: at("06:05", day),
      })),
    });
    const evening = at("22:00", 21);
    vi.setSystemTime(evening);
    await TAKES["a phone's batch"]!(world);
    const stored = (await world.rows()).find(
      (r) => r.takenAt?.getTime() === evening.getTime(),
    )!;
    expect(stored.scheduledFor).toEqual(evening);

    vi.setSystemTime(at("09:20"));
    const open = () => openToday(world);
    const sixOClock = at("06:00").toISOString();
    expect(await open()).toEqual([sixOClock, nineOClock]);
    // The history offers it to the take, also at once.
    const { GET } =
      await import("@/app/api/medications/[id]/dose-history/route");
    for (const now of [at("22:05", 21), at("09:20")]) {
      vi.setSystemTime(now);
      const { rows } = (await world.call(
        GET,
        "GET",
        "/api/medications/{id}/dose-history",
      )) as unknown as {
        rows: { intake: { id: string } | null; nearestSlot?: unknown }[];
      };
      expect(rows.find((r) => r.intake?.id === stored.id)?.nearestSlot).toEqual(
        {
          at: nineOClock,
          timeOfDay: "09:00",
          filled: false,
        },
      );
    }
    await world.call(
      (await eventRoute()).PUT,
      "PUT",
      "/api/medications/{id}/intake/{eventId}",
      { forceSlotInstant: nineOClock },
      { params: { id: world.id, eventId: stored.id } },
    );
    expect(await open()).toEqual([sixOClock]);
  });

  it.each(Object.entries(SKIPS))("skipped by %s", async (_, skip) => {
    const world = await setUp(7);
    vi.setSystemTime(at("09:20"));
    await skip(world);
    expect(await pushes()).toEqual([
      {
        outcome: "skipped",
        slot: nineOClock,
        intakeId: (await world.recorded())!.id,
      },
    ]);
  });

  it("is not open again when only its time is corrected", async () => {
    const world = await setUp(7);
    vi.setSystemTime(at("10:20"));
    await TAKES["the medication page"]!(world);
    const { id: eventId } = (await world.recorded())!;
    await world.call(
      (await eventRoute()).PUT,
      "PUT",
      "/api/medications/{id}/intake/{eventId}",
      { takenAt: at("09:50").toISOString() },
      { params: { id: world.id, eventId } },
    );
    expect((await pushes()).map((p) => p.outcome)).toEqual(["taken"]);
  });
});

describe("a daily dose", () => {
  it.each(Object.entries(TAKES))("taken by %s", async (_, take) => {
    const world = await setUp(null);
    vi.setSystemTime(at("09:20"));
    await take(world);
    expect(await pushes()).toEqual([
      {
        outcome: "taken",
        slot: nineOClock,
        intakeId: (await world.recorded())!.id,
      },
    ]);
  });

  it("stays asked for beside an additional take three minutes after it", async () => {
    const world = await setUp(null);
    vi.setSystemTime(at("09:03"));
    await world.call(
      (await intakeRoute()).POST,
      "POST",
      "/api/medications/{id}/intake",
      { skipped: false, takenAt: at("09:03").toISOString(), extraDose: true },
    );
    const extra = (await world.recorded())!;
    expect(await pushes()).toEqual([
      { outcome: "taken", slot: null, intakeId: extra.id },
    ]);
    // A push without a slot replaces no other dose's.
    expect(
      push.sent.find((p) => p.payload.intakeId === extra.id)?.collapseId,
    ).toBe(`intake-${extra.id}`);

    // Undoing it opens nothing.
    push.sent.length = 0;
    await UNDOS["deleting it"]!(world, extra.id);
    expect(await pushes()).toEqual([]);
  });

  it("is left alone by a take of another day filled in", async () => {
    const world = await setUp(null);
    vi.setSystemTime(at("09:20"));
    const { POST } =
      await import("@/app/api/medications/[id]/intake/backfill/route");
    await world.call(POST, "POST", "/api/medications/{id}/intake/backfill", {
      from: "2026-07-18",
      to: "2026-07-19",
    });
    expect(await pushes()).toEqual([]);
  });
});
