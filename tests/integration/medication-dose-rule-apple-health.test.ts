/**
 * The rule for one dose recorded in HealthLog and in Apple Health, through
 * the shipped routes and real Postgres (`scheduling/dose-rule.ts`).
 *
 *   - A skip from Apple Health never replaces a take recorded in HealthLog,
 *     and answers `duplicate`: the app builds in use re-send an entry
 *     answered with any status they do not know here.
 *   - A take from Apple Health joins the take recorded in HealthLog: its id is
 *     attached, the recorded time and origin stay.
 *   - Deleting the dose in Apple Health takes the id off a take recorded in
 *     HealthLog and leaves the dose and its stock; a dose only Apple Health
 *     recorded is deleted and refunded.
 *   - A row whose origin is not on record counts as recorded in HealthLog.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { behindSlotLock } from "./behind-slot-lock";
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

const USER = "user-dose-rule";
const STOCK = 30;
const DAY_MS = 86_400_000;
const MIN = 60_000;
/** Yesterday, 08:00 UTC: the slot of the 08:00 schedule. */
const SLOT = new Date(
  Math.floor(Date.now() / DAY_MS) * DAY_MS - DAY_MS + 8 * 3_600_000,
);
const OWN_TIME = new Date(SLOT.getTime() + 5 * MIN);
const HEALTH_TIME = new Date(SLOT.getTime() + 20 * MIN);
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
    },
  });
  const session = await prisma().session.create({
    data: { userId: USER, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
});

/** A mirrored medication and its pack, both there for a month. */
async function medication(): Promise<string> {
  const createdAt = new Date(SLOT.getTime() - 30 * DAY_MS);
  const med = await prisma().medication.create({
    data: {
      userId: USER,
      name: "Ramipril",
      dose: "5 mg",
      externalSource: "APPLE_HEALTH",
      externalId: "hk-concept",
      createdAt,
      schedules: {
        create: [
          { windowStart: "08:00", windowEnd: "10:00", timesOfDay: ["08:00"] },
        ],
      },
      inventoryItems: {
        create: [
          { userId: USER, unitsTotal: STOCK, unitsRemaining: STOCK, createdAt },
        ],
      },
    },
    select: { id: true },
  });
  return med.id;
}

function request(url: string, method: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** The person's own entry on the web. */
async function recordInHealthLog(
  medicationId: string,
  dose: { takenAt?: Date; skipped?: boolean },
) {
  const { POST } = await import("@/app/api/medications/[id]/intake/route");
  const res = await POST(
    request(`/api/medications/${medicationId}/intake`, "POST", {
      scheduledFor: SLOT.toISOString(),
      ...(dose.skipped
        ? { skipped: true }
        : { takenAt: dose.takenAt!.toISOString() }),
    }),
    { params: Promise.resolve({ id: medicationId }) },
  );
  expect(res.status).toBe(201);
}

/** What the iPhone posts for one Apple Health dose event. */
async function sendFromHealth(
  medicationId: string,
  externalId: string,
  dose: { takenAt: Date } | "skipped",
): Promise<string> {
  const { POST } = await import("@/app/api/medications/intake/bulk/route");
  const res = await POST(
    request("/api/medications/intake/bulk", "POST", {
      entries: [
        {
          medicationId,
          scheduledFor: SLOT.toISOString(),
          source: "APPLE_HEALTH",
          externalId,
          ...(dose === "skipped"
            ? { skipped: true }
            : { takenAt: dose.takenAt.toISOString() }),
        },
      ],
    }),
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    data: { entries: Array<{ status: string }> };
  };
  return body.data.entries[0].status;
}

async function deleteInHealth(externalIds: string[]): Promise<number> {
  const { DELETE } =
    await import("@/app/api/medications/intake/by-external-ids/route");
  const res = await DELETE(
    request("/api/medications/intake/by-external-ids", "DELETE", {
      externalIds,
    }),
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as { data: { deletedCount: number } };
  return body.data.deletedCount;
}

async function liveRows(medicationId: string) {
  return prisma().medicationIntakeEvent.findMany({
    where: { medicationId, deletedAt: null },
    select: {
      takenAt: true,
      skipped: true,
      takenVia: true,
      externalId: true,
      syncVersion: true,
    },
  });
}

async function unitsLeft(medicationId: string): Promise<number> {
  const item = await prisma().medicationInventoryItem.findFirstOrThrow({
    where: { medicationId },
  });
  return Number(item.unitsRemaining);
}

describe("a skip from Apple Health", () => {
  it("leaves a take recorded in HealthLog and answers duplicate", async () => {
    const med = await medication();
    await recordInHealthLog(med, { takenAt: OWN_TIME });
    expect(await unitsLeft(med)).toBe(STOCK - 1);

    expect(await sendFromHealth(med, "hk-skip", "skipped")).toBe("duplicate");
    // The app may send it again; the answer stays the same.
    expect(await sendFromHealth(med, "hk-skip", "skipped")).toBe("duplicate");

    expect(await liveRows(med)).toMatchObject([
      { takenAt: OWN_TIME, skipped: false, takenVia: "WEB", externalId: null },
    ]);
    expect(await unitsLeft(med)).toBe(STOCK - 1);

    // Nothing of the skip is on the dose, so its deletion changes nothing.
    expect(await deleteInHealth(["hk-skip"])).toBe(0);
    expect(await liveRows(med)).toHaveLength(1);
  });

  it("corrects a take only Apple Health recorded", async () => {
    const med = await medication();
    await sendFromHealth(med, "hk-1", { takenAt: HEALTH_TIME });
    expect(await unitsLeft(med)).toBe(STOCK - 1);

    // An edit in Health is a new record for the same scheduled dose.
    expect(await sendFromHealth(med, "hk-2", "skipped")).toBe("updated");
    expect(await liveRows(med)).toMatchObject([
      { takenAt: null, skipped: true, externalId: "hk-2" },
    ]);
    expect(await unitsLeft(med)).toBe(STOCK);
  });

  it("leaves a skip recorded in HealthLog without its id", async () => {
    const med = await medication();
    await recordInHealthLog(med, { skipped: true });

    expect(await sendFromHealth(med, "hk-skip", "skipped")).toBe("duplicate");
    expect(await deleteInHealth(["hk-skip"])).toBe(0);
    expect(await liveRows(med)).toMatchObject([
      { skipped: true, externalId: null },
    ]);
  });
});

describe("a take from Apple Health", () => {
  it("joins the take recorded in HealthLog and keeps its time and origin", async () => {
    const med = await medication();
    await recordInHealthLog(med, { takenAt: OWN_TIME });

    expect(await sendFromHealth(med, "hk-1", { takenAt: HEALTH_TIME })).toBe(
      "updated",
    );
    expect(await liveRows(med)).toMatchObject([
      { takenAt: OWN_TIME, takenVia: "WEB", externalId: "hk-1" },
    ]);
    expect(await unitsLeft(med)).toBe(STOCK - 1);
    expect(await sendFromHealth(med, "hk-1", { takenAt: HEALTH_TIME })).toBe(
      "duplicate",
    );
  });

  it("answers a dose skipped in HealthLog", async () => {
    const med = await medication();
    await recordInHealthLog(med, { skipped: true });

    expect(await sendFromHealth(med, "hk-1", { takenAt: HEALTH_TIME })).toBe(
      "updated",
    );
    expect(await liveRows(med)).toMatchObject([
      { takenAt: HEALTH_TIME, skipped: false, takenVia: "APPLE_HEALTH" },
    ]);
  });
});

/** A dose Health logged on its own time: no scheduled time of the plan. */
async function sendUnscheduled(
  medicationId: string,
  externalId: string,
  takenAt: Date,
) {
  const { POST } = await import("@/app/api/medications/intake/bulk/route");
  const res = await POST(
    request("/api/medications/intake/bulk", "POST", {
      entries: [
        {
          medicationId,
          scheduledFor: takenAt.toISOString(),
          source: "APPLE_HEALTH",
          externalId,
          takenAt: takenAt.toISOString(),
        },
      ],
    }),
  );
  return (await res.json()).data.entries[0].status as string;
}
/** Half past eight, clear of the slot's own minute. */
const TICKED = new Date(SLOT.getTime() + 30 * MIN);
const after = (minutes: number) => new Date(TICKED.getTime() + minutes * MIN);

describe("a dose Apple Health sends for a slot taken in HealthLog", () => {
  // Unscheduled, it is a dose of its own: one swallowed is worse than one
  // shown twice. Only within five minutes is it the same one.
  it.each([
    [-5, 1],
    [0, 1],
    [5, 1],
    [-6, 2],
    [6, 2],
    [20, 2],
    [180, 2],
  ])("unscheduled, %i minutes off: %i dose(s)", async (minutes, doses) => {
    const med = await medication();
    await recordInHealthLog(med, { takenAt: TICKED });
    expect(await sendUnscheduled(med, "hk-1", after(minutes))).toBe(
      doses === 1 ? "updated" : "inserted",
    );
    const rows = await liveRows(med);
    expect(rows).toHaveLength(doses);
    expect(rows).toContainEqual(
      expect.objectContaining({ takenAt: TICKED, takenVia: "WEB" }),
    );
    expect(await unitsLeft(med)).toBe(STOCK - doses);

    const { GET } = await import("@/app/api/medications/route");
    const list = (await (
      await GET(new Request("http://localhost/api/medications") as never)
    ).json()) as {
      data: Array<{ lastTakenAt: string | null }>;
    };
    expect(list.data[0].lastTakenAt).toBe(
      (doses === 2 && minutes > 0 ? after(minutes) : TICKED).toISOString(),
    );
  });

  // Scheduled, it names the slot and is that slot's dose, however late.
  it.each([20, 300])("scheduled, %i minutes off: one dose", async (minutes) => {
    const med = await medication();
    await recordInHealthLog(med, { takenAt: TICKED });
    expect(await sendFromHealth(med, "hk-1", { takenAt: after(minutes) })).toBe(
      "updated",
    );
    expect(await liveRows(med)).toMatchObject([
      { takenAt: TICKED, takenVia: "WEB", externalId: "hk-1" },
    ]);
    expect(await unitsLeft(med)).toBe(STOCK - 1);
  });

  it("unscheduled fills a slot that is still open, or taken by the server", async () => {
    const med = await medication();
    expect(await sendUnscheduled(med, "hk-1", after(20))).toBe("inserted");
    expect(await liveRows(med)).toHaveLength(1);
    await prisma().medicationIntakeEvent.updateMany({
      data: {
        takenAt: SLOT,
        autoRecorded: true,
        takenVia: "AUTO",
        externalId: null,
      },
    });
    expect(await sendUnscheduled(med, "hk-2", after(20))).toBe("updated");
    expect(await liveRows(med)).toMatchObject([
      { takenAt: after(20), takenVia: "APPLE_HEALTH" },
    ]);
  });

  it("unscheduled is not swallowed by a tap that lands just before it", async () => {
    const med = await medication();
    await behindSlotLock<unknown>(
      { userId: USER, medicationId: med, slot: SLOT },
      [
        () => recordInHealthLog(med, { takenAt: TICKED }),
        () => sendUnscheduled(med, "hk-1", after(60)),
      ],
    );
    expect(await liveRows(med)).toHaveLength(2);
    expect(await unitsLeft(med)).toBe(STOCK - 2);
  });
});

describe("a dose deleted in Apple Health", () => {
  it("stays when it was recorded in HealthLog, without the Health id", async () => {
    const med = await medication();
    await recordInHealthLog(med, { takenAt: OWN_TIME });
    await sendFromHealth(med, "hk-1", { takenAt: HEALTH_TIME });
    const [before] = await liveRows(med);

    expect(await deleteInHealth(["hk-1"])).toBe(0);
    expect(await liveRows(med)).toMatchObject([
      {
        takenAt: OWN_TIME,
        takenVia: "WEB",
        externalId: null,
        // Paired devices see the change on the sync feed.
        syncVersion: before.syncVersion + 1,
      },
    ]);
    expect(await unitsLeft(med)).toBe(STOCK - 1);
  });

  it("goes, with its stock back, when only Apple Health recorded it", async () => {
    const med = await medication();
    await sendFromHealth(med, "hk-1", { takenAt: HEALTH_TIME });
    expect(await unitsLeft(med)).toBe(STOCK - 1);

    expect(await deleteInHealth(["hk-1"])).toBe(1);
    expect(await liveRows(med)).toEqual([]);
    expect(await unitsLeft(med)).toBe(STOCK);
  });

  // A decision made here on a dose Health had recorded is the person's own.
  it.each([
    ["on the card", { status: "skipped" }],
    ["in the history", { takenAt: null, skipped: true }],
  ])("leaves a skip recorded over it, %s", async (where, body) => {
    const med = await medication();
    await sendFromHealth(med, "hk-1", { takenAt: HEALTH_TIME });
    const { id, syncVersion } =
      await prisma().medicationIntakeEvent.findFirstOrThrow({
        where: { medicationId: med, deletedAt: null },
      });
    const sent = { ...body, expectedSyncVersion: syncVersion };
    const res = await (where === "on the card"
      ? (await import("@/app/api/medications/intake/route")).POST(
          request("/api/medications/intake", "POST", { intakeId: id, ...sent }),
        )
      : (await import("@/app/api/medications/[id]/intake/[eventId]/route")).PUT(
          request(`/api/medications/${med}/intake/${id}`, "PUT", sent),
          {
            params: Promise.resolve({ id: med, eventId: id }),
          },
        ));
    expect(res.status).toBe(200);

    expect(await deleteInHealth(["hk-1"])).toBe(0);
    expect(await liveRows(med)).toMatchObject([
      { takenAt: null, skipped: true, externalId: null },
    ]);
    expect(await unitsLeft(med)).toBe(STOCK);
  });

  it("goes when Health recorded the skip", async () => {
    const med = await medication();
    await sendFromHealth(med, "hk-1", { takenAt: HEALTH_TIME });
    await sendFromHealth(med, "hk-2", "skipped");
    expect(await deleteInHealth(["hk-2"])).toBe(1);
    expect(await liveRows(med)).toEqual([]);
  });

  // The order the two records arrive in must not decide whether the dose
  // survives: a queued tap can reach the server after the Health record.
  it.each([
    ["on its slot", { scheduledFor: SLOT }],
    ["without naming a slot", {}],
  ])(
    "stays when the person ticked it off here after Health recorded it, %s",
    async (_name, named) => {
      const med = await medication();
      await sendFromHealth(med, "hk-1", { takenAt: HEALTH_TIME });

      const { POST } = await import("@/app/api/medications/[id]/intake/route");
      const res = await POST(
        request(`/api/medications/${med}/intake`, "POST", {
          ...named,
          takenAt: OWN_TIME,
        }),
        { params: Promise.resolve({ id: med }) },
      );
      const { data } = (await res.json()) as {
        data: { alreadyTaken: boolean; takenAt: string; syncVersion: number };
      };
      expect(data).toMatchObject({
        alreadyTaken: true,
        takenAt: HEALTH_TIME.toISOString(),
      });
      const [held] = await liveRows(med);
      expect(held).toMatchObject({ takenVia: "WEB", externalId: "hk-1" });
      expect(data.syncVersion).toBe(held.syncVersion);

      expect(await sendFromHealth(med, "hk-2", "skipped")).toBe("duplicate");
      expect(await deleteInHealth(["hk-1"])).toBe(0);
      expect(await liveRows(med)).toMatchObject([
        { takenAt: HEALTH_TIME, skipped: false, externalId: null },
      ]);
      expect(await unitsLeft(med)).toBe(STOCK - 1);
    },
  );

  // The deletion waits behind the tap on the slot's lock. Told "taken", the
  // dose is there.
  it.each(["the card", "the dose list"])(
    "stays when it reaches the server right behind the tap on %s",
    async (surface) => {
      const med = await medication();
      await sendFromHealth(med, "hk-1", { takenAt: HEALTH_TIME });
      const row = await prisma().medicationIntakeEvent.findFirstOrThrow({
        where: { medicationId: med },
      });
      const tap = async () => {
        if (surface === "the card") {
          const { POST } = await import("@/app/api/medications/intake/route");
          return POST(
            request("/api/medications/intake", "POST", {
              intakeId: row.id,
              status: "taken",
              takenAt: OWN_TIME,
            }),
          );
        }
        const { POST } =
          await import("@/app/api/medications/[id]/intake/route");
        return POST(
          request(`/api/medications/${med}/intake`, "POST", {
            scheduledFor: SLOT,
            takenAt: OWN_TIME,
          }),
          { params: Promise.resolve({ id: med }) },
        );
      };
      const [answer] = await behindSlotLock<unknown>(
        { userId: USER, medicationId: med, slot: SLOT },
        [tap, () => deleteInHealth(["hk-1"])],
      );
      expect((await (answer as Response).json()).data).toMatchObject({
        alreadyTaken: true,
      });
      expect(await liveRows(med)).toMatchObject([
        { takenAt: HEALTH_TIME, takenVia: "WEB", externalId: null },
      ]);
      expect(await unitsLeft(med)).toBe(STOCK - 1);
    },
  );

  it("is recorded anew when Health removed it before the tap was written", async () => {
    const med = await medication();
    await sendFromHealth(med, "hk-1", { takenAt: HEALTH_TIME });
    const held = await prisma().medicationIntakeEvent.findFirstOrThrow({
      where: { medicationId: med },
    });
    await deleteInHealth(["hk-1"]);
    const { claimTake } =
      await import("@/lib/medications/scheduling/slot-move");
    // The row a writer found a moment ago is no answer once it is gone.
    expect(await claimTake(prisma(), held, "WEB")).toBeNull();
  });

  it("stays when the person marked the very row taken after Health did", async () => {
    const med = await medication();
    await sendFromHealth(med, "hk-1", { takenAt: HEALTH_TIME });
    const row = await prisma().medicationIntakeEvent.findFirstOrThrow({
      where: { medicationId: med },
    });
    const { POST } = await import("@/app/api/medications/intake/route");
    const res = await POST(
      request("/api/medications/intake", "POST", {
        intakeId: row.id,
        status: "taken",
      }),
    );
    expect(res.status).toBe(200);

    expect(await deleteInHealth(["hk-1"])).toBe(0);
    expect(await liveRows(med)).toMatchObject([
      { takenAt: HEALTH_TIME, takenVia: "WEB", externalId: null },
    ]);
  });

  it("leaves the as-needed dose logged here within the same minute", async () => {
    const med = await medication();
    await prisma().medicationSchedule.deleteMany();
    await prisma().medication.update({
      where: { id: med },
      data: { asNeeded: true },
    });
    await sendFromHealth(med, "hk-1", { takenAt: HEALTH_TIME });
    const { POST } = await import("@/app/api/medications/[id]/intake/route");
    await POST(
      request(`/api/medications/${med}/intake`, "POST", {
        takenAt: new Date(HEALTH_TIME.getTime() + 20_000).toISOString(),
      }),
      { params: Promise.resolve({ id: med }) },
    );
    // Every dose taken when needed is one of its own.
    expect(await liveRows(med)).toHaveLength(2);

    expect(await deleteInHealth(["hk-1"])).toBe(1);
    expect(await liveRows(med)).toMatchObject([{ externalId: null }]);
    expect(await unitsLeft(med)).toBe(STOCK - 1);
  });

  it("stays when the person turned a Health skip into a take", async () => {
    const med = await medication();
    await sendFromHealth(med, "hk-1", "skipped");
    const row = await prisma().medicationIntakeEvent.findFirstOrThrow({
      where: { medicationId: med },
    });
    const { PUT } =
      await import("@/app/api/medications/[id]/intake/[eventId]/route");
    const res = await PUT(
      request(`/api/medications/${med}/intake/${row.id}`, "PUT", {
        takenAt: OWN_TIME.toISOString(),
        skipped: false,
      }),
      { params: Promise.resolve({ id: med, eventId: row.id }) },
    );
    expect(res.status).toBe(200);

    expect(await deleteInHealth(["hk-1"])).toBe(0);
    expect(await liveRows(med)).toMatchObject([
      { takenAt: OWN_TIME, externalId: null },
    ]);
  });

  it("stays when the origin of the take is not on record", async () => {
    const med = await medication();
    await prisma().medicationIntakeEvent.create({
      data: {
        userId: USER,
        medicationId: med,
        scheduledFor: SLOT,
        takenAt: OWN_TIME,
        source: "REMINDER",
        takenVia: null,
        externalId: "hk-old",
      },
    });

    expect(await deleteInHealth(["hk-old"])).toBe(0);
    expect(await liveRows(med)).toMatchObject([
      { takenAt: OWN_TIME, externalId: null },
    ]);
  });
});
