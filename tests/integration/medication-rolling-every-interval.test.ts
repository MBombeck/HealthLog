/**
 * "Every n days after the last dose", for every short n and every way a dose
 * is recorded.
 *
 * The late window of the last take reaches five days. At two to five days
 * between doses it covered the next one, so skipping or taking that dose was
 * stored on the one before it: a skip left the dose due, and a take whose
 * predecessor was exactly on time was not stored at all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { buildMedicationsList } from "@/lib/medications/list-read";
import {
  markMedicationSkipped,
  markMedicationTaken,
} from "@/lib/telegram-dose-writes";
import { namedDoseOf } from "@/lib/telegram-dose-button";

import { getPrismaClient, truncateAllTables } from "./setup";
import { cookieJar } from "./mock-next-headers";

vi.mock("next/headers", async () =>
  (await import("./medication-dose-state-fixtures")).nextHeadersMock(),
);

const USER_ID = "user-rolling-every-interval";
const TZ = "Europe/Berlin";
const LAST_SLOT = Date.parse("2026-07-21T06:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const WAYS = ["web, dose named", "app, moment only", "Telegram"] as const;
type Way = (typeof WAYS)[number];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(LAST_SLOT);
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  await prisma.user.create({
    data: { id: USER_ID, username: "rolling-every-interval", timezone: TZ },
  });
  const session = await prisma.session.create({
    data: { userId: USER_ID, expiresAt: new Date(LAST_SLOT + 60 * DAY) },
  });
  cookieJar.clear();
  cookieJar.set("healthlog_session", session.id);
});

afterEach(() => {
  vi.useRealTimers();
});

async function plan(
  days: number,
  minutesLate: number,
  changed: boolean,
): Promise<string> {
  const prisma = getPrismaClient();
  const { id } = await prisma.medication.create({
    data: {
      userId: USER_ID,
      name: "Patch",
      dose: "1",
      startsOn: new Date("2026-01-01T00:00:00.000Z"),
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      schedules: {
        create: {
          windowStart: "08:00",
          windowEnd: "08:00",
          timesOfDay: ["08:00"],
          rollingIntervalDays: days,
          scheduleType: "SCHEDULED",
        },
      },
    },
  });
  await prisma.medicationIntakeEvent.create({
    data: {
      userId: USER_ID,
      medicationId: id,
      scheduledFor: new Date(LAST_SLOT),
      takenAt: new Date(LAST_SLOT + minutesLate * 60_000),
      source: "WEB",
    },
  });
  if (changed) {
    // The label was edited an hour after the last dose.
    await prisma.medicationScheduleRevision.create({
      data: {
        medicationId: id,
        validFrom: new Date("2026-01-01T00:00:00.000Z"),
        validUntil: new Date(LAST_SLOT + HOUR),
        payload: [
          {
            timesOfDay: ["08:00"],
            windowStart: "08:00",
            windowEnd: "08:00",
            daysOfWeek: null,
            rrule: null,
            rollingIntervalDays: days,
            scheduleType: "SCHEDULED",
            cyclicOnWeeks: null,
            cyclicOffWeeks: null,
            doseWindows: null,
          },
        ],
      },
    });
  }
  return id;
}

async function post(path: string, id: string, body: unknown): Promise<void> {
  const route = path.endsWith("bulk")
    ? await import("@/app/api/medications/intake/bulk/route")
    : await import("@/app/api/medications/[id]/intake/route");
  const res = await (
    route.POST as unknown as (
      r: NextRequest,
      c: { params: Promise<{ id: string }> },
    ) => Promise<Response>
  )(
    new NextRequest(`http://localhost${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );
  expect(res.status).toBeLessThan(300);
}

async function record(way: Way, id: string, skipped: boolean, due: number) {
  const now = new Date().toISOString();
  if (way === "web, dose named") {
    await post(`/api/medications/${id}/intake`, id, {
      skipped,
      scheduledFor: new Date(due).toISOString(),
      ...(!skipped && { takenAt: now }),
    });
  } else if (way === "app, moment only") {
    await post("/api/medications/intake/bulk", id, {
      entries: [
        {
          medicationId: id,
          skipped,
          idempotencyKey: `k-${now}`,
          ...(skipped ? { scheduledFor: now } : { takenAt: now }),
        },
      ],
    });
  } else if (skipped) {
    await markMedicationSkipped({
      userId: USER_ID,
      userTz: TZ,
      medicationId: id,
      tap: {
        chatId: "1",
        messageId: due,
        dose: namedDoseOf(new Date(due), TZ),
      },
    });
  } else {
    const done = await markMedicationTaken(USER_ID, id, `t-${now}`, "en", TZ);
    expect(done.ok).toBe(true);
  }
}

const nextDue = async (id: string) =>
  (await buildMedicationsList(USER_ID, TZ)).find((m) => m.id === id)?.nextDueAt;

const liveRows = (medicationId: string) =>
  getPrismaClient().medicationIntakeEvent.findMany({
    where: { medicationId, deletedAt: null },
    orderBy: { createdAt: "asc" },
  });

const CASES = [1, 2, 3, 4, 5, 6, 7].flatMap((days) =>
  [
    { minutesLate: 0, changed: false },
    { minutesLate: 20, changed: false },
    { minutesLate: 20, changed: true },
  ].map((last) => ({ days, ...last })),
);

describe.each(WAYS)("%s", (way) => {
  it.each(CASES)(
    "skips the open dose, every $days days, last one $minutesLate min late, plan changed since: $changed",
    async ({ days, minutesLate, changed }) => {
      const id = await plan(days, minutesLate, changed);
      const due = LAST_SLOT + days * DAY;
      vi.setSystemTime(due + 2 * HOUR);
      expect(await nextDue(id)).toBe(new Date(due).toISOString());

      await record(way, id, true, due);

      expect(await nextDue(id)).toBe(new Date(due + days * DAY).toISOString());
      const skips = (await liveRows(id)).filter((row) => row.skipped);
      expect(skips.map((row) => row.scheduledFor.getTime())).toEqual([due]);
    },
  );

  it.each(CASES)(
    "takes the open dose, every $days days, last one $minutesLate min late, plan changed since: $changed",
    async ({ days, minutesLate, changed }) => {
      const id = await plan(days, minutesLate, changed);
      const due = LAST_SLOT + days * DAY;
      const at = due + 2 * HOUR;
      vi.setSystemTime(at);

      await record(way, id, false, due);

      const takes = (await liveRows(id)).filter((row) => row.takenAt);
      expect(takes.map((row) => row.takenAt!.getTime()).sort()).toEqual([
        LAST_SLOT + minutesLate * 60_000,
        at,
      ]);
      // The new take is about this dose, not a late one of the last.
      const taken = takes.find((row) => row.takenAt!.getTime() === at)!;
      expect(taken.scheduledFor.getTime()).toBeGreaterThanOrEqual(due);
      expect(await nextDue(id)).toBe(new Date(due + days * DAY).toISOString());
    },
  );
});
