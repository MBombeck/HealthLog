/**
 * An iPhone app up to 1.7.3 archives a medication by sending
 * `DELETE /api/medications/{id}`, and brings it back with
 * `PUT { active: true }`. The server used to delete the medication with every
 * recorded dose on that call. It archives instead, the way the web's pause
 * switch does; a newer app and every other client still delete.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

const { DELETE, GET, PUT } = await import("@/app/api/medications/[id]/route");

const appAgent = (version: string) =>
  `HealthLog-iOS/${version} (dev.healthlog.app)`;
const BROWSER =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1";

async function signIn(username: string): Promise<string> {
  const prisma = getPrismaClient();
  const user = await prisma.user.create({
    data: {
      username,
      email: `${username}@example.test`,
      timezone: "Europe/Berlin",
      locale: "en",
    },
  });
  const session = await prisma.session.create({
    data: { userId: user.id, expiresAt: new Date(Date.now() + 600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
  return user.id;
}

/** A daily medication with two doses taken, one skipped and one still due. */
async function seedMedication(userId: string): Promise<string> {
  const hour = 3_600_000;
  const at = (hours: number) => new Date(Date.now() + hours * hour);
  const medication = await getPrismaClient().medication.create({
    data: {
      userId,
      name: "Ramipril",
      dose: "5 mg",
      schedules: { create: [{ windowStart: "08:00", windowEnd: "09:00" }] },
      intakeEvents: {
        create: [
          { userId, scheduledFor: at(-72), takenAt: at(-72) },
          { userId, scheduledFor: at(-48), takenAt: at(-47) },
          { userId, scheduledFor: at(-24), skipped: true },
          { userId, scheduledFor: at(1) },
        ],
      },
    },
  });
  return medication.id;
}

function call(
  handler: typeof DELETE,
  method: string,
  id: string,
  userAgent: string,
  body?: unknown,
) {
  return handler(
    new NextRequest(`http://localhost/api/medications/${id}`, {
      method,
      headers: { "content-type": "application/json", "user-agent": userAgent },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ id }) },
  );
}

const stored = (id: string) =>
  getPrismaClient().medication.findUnique({
    where: { id },
    include: { intakeEvents: true, schedules: true, pauseEras: true },
  });

const audits = async (action: string) =>
  getPrismaClient().auditLog.findMany({ where: { action } });

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
});

describe("DELETE from an iPhone app that means archive", () => {
  it("keeps the medication and its doses, and undo brings it back", async () => {
    const userId = await signIn("older-app");
    const id = await seedMedication(userId);
    const before = await stored(id);

    const res = await call(DELETE, "DELETE", id, appAgent("1.7.3"));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ deleted: true });

    const archived = await stored(id);
    expect(archived?.active).toBe(false);
    expect(archived?.pausedAt).toBeInstanceOf(Date);
    expect(archived?.pauseEras).toHaveLength(1);
    expect(archived?.schedules).toEqual(before?.schedules);
    expect(archived?.intakeEvents).toHaveLength(4);
    expect(new Set(archived?.intakeEvents)).toEqual(
      new Set(before?.intakeEvents),
    );

    expect(await audits("medication.delete")).toEqual([]);
    const [entry, ...more] = await audits("medication.delete.archived");
    expect(more).toEqual([]);
    expect(entry.userId).toBe(userId);
    expect(JSON.parse(entry.details ?? "{}")).toEqual({
      medicationId: id,
      name: "Ramipril",
      client: "ios/1.7.3",
    });

    const undo = await call(PUT, "PUT", id, appAgent("1.7.3"), {
      active: true,
    });
    expect(undo.status).toBe(200);
    const back = await stored(id);
    expect(back?.active).toBe(true);
    expect(back?.pausedAt).toBeNull();
    expect(back?.intakeEvents).toHaveLength(4);

    const read = await call(GET, "GET", id, appAgent("1.7.3"));
    expect((await read.json()).data.active).toBe(true);
  });

  it("leaves exactly what the web's pause switch leaves", async () => {
    const userId = await signIn("same-as-web");
    const onPhone = await seedMedication(userId);
    const onWeb = await seedMedication(userId);
    await call(DELETE, "DELETE", onPhone, appAgent("1.7.3"));
    await call(PUT, "PUT", onWeb, BROWSER, { active: false });

    const shape = async (id: string) => {
      const row = await stored(id);
      return {
        active: row?.active,
        paused: row?.pausedAt !== null,
        eras: row?.pauseEras.map((era) => era.resumedAt),
        doses: row?.intakeEvents
          .map((e) => [e.takenAt !== null, e.skipped, e.deletedAt !== null])
          .sort(),
      };
    };
    expect(await shape(onPhone)).toEqual(await shape(onWeb));
  });

  it("answers a repeated call the same and changes nothing more", async () => {
    const id = await seedMedication(await signIn("queue-replay"));
    await call(DELETE, "DELETE", id, appAgent("1.7.3"));
    const first = await stored(id);

    const again = await call(DELETE, "DELETE", id, appAgent("1.7.3"));
    expect(again.status).toBe(200);
    expect((await again.json()).data).toEqual({ deleted: true });
    expect(await stored(id)).toEqual(first);
    expect(await audits("medication.delete.archived")).toHaveLength(1);
  });

  it.each(["HealthLog-iOS", appAgent("unknown"), appAgent("1.8.0-beta")])(
    "archives when the app names no version it can be judged by: %s",
    async (agent) => {
      const id = await seedMedication(await signIn("unreadable"));
      expect((await call(DELETE, "DELETE", id, agent)).status).toBe(200);
      expect((await stored(id))?.active).toBe(false);
    },
  );

  it("does not reach somebody else's medication", async () => {
    const id = await seedMedication(await signIn("owner"));
    await signIn("stranger");
    expect((await call(DELETE, "DELETE", id, appAgent("1.7.3"))).status).toBe(
      404,
    );
    expect((await stored(id))?.active).toBe(true);
  });
});

describe("DELETE from everyone else", () => {
  it.each([
    appAgent("1.7.4"),
    appAgent("1.10.0"),
    BROWSER,
    "HealthLog-Android/1.7.0 (dev.healthlog.app)",
  ])("still deletes the medication and its doses: %s", async (agent) => {
    const id = await seedMedication(await signIn("deletes"));
    const res = await call(DELETE, "DELETE", id, agent);
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ deleted: true });
    expect(await stored(id)).toBeNull();
    expect(
      await getPrismaClient().medicationIntakeEvent.count({
        where: { medicationId: id },
      }),
    ).toBe(0);
    expect(await audits("medication.delete")).toHaveLength(1);
    expect(await audits("medication.delete.archived")).toEqual([]);
  });
});

describe("switching a medication back on", () => {
  it("records the pause of one switched off before pauses were kept", async () => {
    const userId = await signIn("no-pause-row");
    const id = await seedMedication(userId);
    const pausedAt = new Date("2026-02-01T08:00:00Z");
    await getPrismaClient().medication.update({
      where: { id },
      data: { active: false, pausedAt },
    });

    const res = await call(PUT, "PUT", id, BROWSER, { active: true });
    expect(res.status).toBe(200);

    const after = await stored(id);
    expect(after).toMatchObject({ active: true, pausedAt: null });
    expect(after?.pauseEras).toEqual([
      expect.objectContaining({ pausedAt, resumedAt: expect.any(Date) }),
    ]);
  });

  it("drops the open doses of the pause and keeps what was recorded in it", async () => {
    const userId = await signIn("same-day-pause");
    const id = await seedMedication(userId);
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000);
    const [open, taken] = await Promise.all([
      getPrismaClient().medicationIntakeEvent.create({
        data: { userId, medicationId: id, scheduledFor: at(-60) },
      }),
      getPrismaClient().medicationIntakeEvent.create({
        data: {
          userId,
          medicationId: id,
          scheduledFor: at(-30),
          takenAt: at(-30),
        },
      }),
    ]);
    await getPrismaClient().medication.update({
      where: { id },
      data: {
        active: false,
        pausedAt: at(-90),
        pauseEras: { create: { userId, pausedAt: at(-90) } },
      },
    });

    const res = await call(PUT, "PUT", id, BROWSER, { active: true });
    expect(res.status).toBe(200);

    const rows = (await stored(id))?.intakeEvents ?? [];
    const deletedAt = (row: string) =>
      rows.find((r) => r.id === row)?.deletedAt;
    expect(deletedAt(open.id)).toBeInstanceOf(Date);
    expect(deletedAt(taken.id)).toBeNull();
    // The dose still ahead is due as before.
    expect(
      rows.filter((r) => r.scheduledFor > new Date() && !r.deletedAt),
    ).toHaveLength(1);
  });
});
