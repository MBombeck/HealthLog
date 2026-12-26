/**
 * #1028 — a medication added in the afternoon, dosed 09:00 / 14:00 / 21:00.
 *
 * The 14:00 dose of the creation day is recorded afterwards through the real
 * intake route, the 21:00 dose likewise, and the 09:00 slot of that day holds
 * only the pending placeholder the today projector mints for every slot of
 * the day, stamped auto-missed by the hourly pass. The Verlauf ledger and the
 * compliance payload must both read that day as two slots taken on time: the
 * 14:00 dose on its own slot (not an off-schedule take "due" at 21:00), and
 * no 09:00 row at all, since the medication did not exist yet.
 *
 * Everything goes through the shipped `POST` / `GET` exports against Postgres,
 * so the write-side slot resolution, the stored rows and both read models are
 * exercised in one pipe.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NextRequest } from "next/server";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { COMPLIANCE_EVENT_SELECT } from "@/lib/analytics/compliance/types";
import { getDoseDays } from "@/lib/gamification/care-metrics";
import { readDosedMedications } from "@/lib/medications/adherence";
import { runIntakeAutoSkipPass } from "@/lib/jobs/intake-auto-skip";
import {
  attributeIntake,
  openSlotsOf,
  slotFieldsOf,
  slotsForTake,
  takeWindow,
} from "@/components/medications/intake-form/slot-attribution";
import { localDayWindow, localHmAsUtc } from "@/lib/tz/local-day";
import { instantFromField } from "@/lib/tz/instant-field";
import { SERVER_FEATURES } from "@/lib/server-features";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";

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

const DAY_MS = 24 * 60 * 60 * 1000;

type Handler = (
  request: NextRequest,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  context: { params: Promise<any> },
) => Promise<Response>;

let counter = 0;

async function signedInUser(tz: string) {
  const suffix = `precreation-${counter++}`;
  const user = await getPrismaClient().user.create({
    data: {
      username: `pc-${suffix}`,
      email: `pc-${suffix}@example.test`,
      role: "USER",
      timezone: tz,
    },
  });
  const session = await getPrismaClient().session.create({
    data: { userId: user.id, expiresAt: new Date(Date.now() + 60_000) },
  });
  cookieJar.set("healthlog_session", session.id);
  return user;
}

async function postIntake(medicationId: string, body: unknown) {
  const { POST } = await import("@/app/api/medications/[id]/intake/route");
  return (POST as Handler)(
    new NextRequest(`http://localhost/api/medications/${medicationId}/intake`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: medicationId }) },
  );
}

/** The day's ledger the way the intake form reads it. */
async function getFormDay(medicationId: string, day: Date, tz: string) {
  // `day` is the take itself where the time matters (`addedAt`).
  const { GET } = await import("@/app/api/medications/[id]/dose-history/route");
  const window = localDayWindow(userDayKey(day, tz), tz);
  const { from, to } = takeWindow(window);
  const query = new URLSearchParams({
    from: from.toISOString(),
    to: to.toISOString(),
    earlierSlots: "true",
  });
  const response = await (GET as Handler)(
    new NextRequest(
      `http://localhost/api/medications/${medicationId}/dose-history?${query}`,
      { method: "GET" },
    ),
    { params: Promise.resolve({ id: medicationId }) },
  );
  expect(response.status).toBe(200);
  const ledger = (await response.json()).data;
  return {
    ledger,
    slots: openSlotsOf(ledger, window, day.toISOString()),
    window,
  };
}

async function getJson(path: string, medicationId: string) {
  const route =
    path === "dose-history"
      ? await import("@/app/api/medications/[id]/dose-history/route")
      : await import("@/app/api/medications/[id]/compliance/route");
  const from = new Date(Date.now() - 90 * DAY_MS).toISOString();
  const response = await (route.GET as Handler)(
    new NextRequest(
      `http://localhost/api/medications/${medicationId}/${path}?from=${encodeURIComponent(from)}`,
      { method: "GET" },
    ),
    { params: Promise.resolve({ id: medicationId }) },
  );
  expect(response.status).toBe(200);
  return (await response.json()).data;
}

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
});

describe("a medication added mid-day (#1028)", () => {
  for (const tz of ["Asia/Kolkata", "America/New_York"]) {
    it(`reads the creation day as two slots taken on time (${tz})`, async () => {
      const prisma = getPrismaClient();
      const user = await signedInUser(tz);
      // Two days back, so every slot of the creation day is long settled
      // whatever the clock says when the suite runs.
      const day = new Date(Date.now() - 2 * DAY_MS);
      const at = (h: number, m = 0) => localHmAsUtc(day, tz, h, m);

      const med = await prisma.medication.create({
        data: {
          userId: user.id,
          name: "Amoxicillin",
          dose: "500mg",
          active: true,
          createdAt: at(16, 5),
          schedules: {
            create: {
              windowStart: "09:00",
              windowEnd: "09:00",
              timesOfDay: ["09:00", "14:00", "21:00"],
              daysOfWeek: null,
              scheduleType: "SCHEDULED",
            },
          },
        },
      });

      // The placeholder the today projector minted for the 09:00 slot,
      // stamped by the auto-miss pass.
      await prisma.medicationIntakeEvent.create({
        data: {
          userId: user.id,
          medicationId: med.id,
          scheduledFor: at(9),
          takenAt: null,
          skipped: false,
          autoMissed: true,
          source: "REMINDER",
        },
      });

      for (const h of [14, 21]) {
        const response = await postIntake(med.id, {
          skipped: false,
          scheduledFor: at(h).toISOString(),
          takenAt: at(h).toISOString(),
        });
        expect(response.status).toBe(201);
      }

      const dayKey = userDayKey(at(12), tz);
      const ledger = await getJson("dose-history", med.id);
      const creationDay = (
        ledger.rows as Array<{
          kind: string;
          at: string;
          status: string;
        }>
      ).filter((r) => userDayKey(new Date(r.at), tz) === dayKey);
      expect(creationDay.map((r) => [r.at, r.kind, r.status])).toEqual([
        [at(14).toISOString(), "slot", "taken_on_time"],
        [at(21).toISOString(), "slot", "taken_on_time"],
      ]);

      const compliance = await getJson("compliance", med.id);
      expect(compliance.dailyCompliance[dayKey]).toMatchObject({
        expected: 2,
        taken: 2,
        onTime: 2,
      });
    });
  }
});

/**
 * The placeholder itself. The auto-miss pass must leave a placeholder on a
 * slot before the medication existed pending, so the raw-row readers (the
 * miss-free streak first) never see a forgotten dose on the creation day;
 * and the migration returns the ones an earlier pass already stamped,
 * without touching an auto-miss that history carried in from before.
 */
describe("placeholders on slots before the medication existed (#1028)", () => {
  const tz = "Asia/Kolkata";

  async function seed() {
    const prisma = getPrismaClient();
    const user = await signedInUser(tz);
    const day = new Date(Date.now() - 2 * DAY_MS);
    const at = (h: number, m = 0) => localHmAsUtc(day, tz, h, m);
    const med = await prisma.medication.create({
      data: {
        userId: user.id,
        name: "Amoxicillin",
        dose: "500mg",
        createdAt: at(16, 5),
        schedules: {
          create: {
            windowStart: "09:00",
            windowEnd: "09:00",
            timesOfDay: ["09:00", "14:00", "21:00"],
            scheduleType: "SCHEDULED",
          },
        },
      },
    });
    const row = (
      scheduledFor: Date,
      extra: { takenAt?: Date; autoMissed?: boolean } = {},
    ) =>
      prisma.medicationIntakeEvent.create({
        data: {
          userId: user.id,
          medicationId: med.id,
          scheduledFor,
          takenAt: extra.takenAt ?? null,
          skipped: false,
          autoMissed: extra.autoMissed ?? false,
          source: "REMINDER",
        },
      });
    return { prisma, user, med, at, row };
  }

  it("the auto-miss pass leaves it pending and the miss-free streak keeps the day", async () => {
    const { prisma, user, at, row } = await seed();
    const placeholder = await row(at(9));
    await row(at(14), { takenAt: at(14) });
    await row(at(21), { takenAt: at(21) });

    await runIntakeAutoSkipPass(prisma, { nowMs: Date.now() });

    const after = await prisma.medicationIntakeEvent.findUniqueOrThrow({
      where: { id: placeholder.id },
    });
    expect(after.autoMissed).toBe(false);

    const events = await prisma.medicationIntakeEvent.findMany({
      where: { userId: user.id, deletedAt: null },
      select: COMPLIANCE_EVENT_SELECT,
    });
    const { missFree } = getDoseDays({
      medications: await readDosedMedications(user.id),
      events,
      from: at(0),
      now: new Date(),
      tz,
    });
    expect(missFree).toContain(userDayKey(at(12), tz));
  });

  it("the migration returns an already stamped placeholder and nothing else", async () => {
    const { prisma, at, row } = await seed();
    const placeholder = await row(at(9), { autoMissed: true });
    // An auto-miss from well before the creation (history a restore carried
    // in) and one after it are real misses and stay.
    const carried = await row(new Date(at(9).getTime() - 3 * DAY_MS), {
      autoMissed: true,
    });
    const afterCreation = await row(at(21), { autoMissed: true });

    const sql = readFileSync(
      join(
        process.cwd(),
        "prisma/migrations/0350_release_pre_creation_placeholder_misses/migration.sql",
      ),
      "utf8",
    );
    await prisma.$executeRawUnsafe(sql);

    const read = (id: string) =>
      prisma.medicationIntakeEvent.findUniqueOrThrow({ where: { id } });
    const released = await read(placeholder.id);
    expect(released.autoMissed).toBe(false);
    expect(released.syncVersion).toBe(placeholder.syncVersion + 1);
    expect((await read(carried.id)).autoMissed).toBe(true);
    expect((await read(afterCreation.id)).autoMissed).toBe(true);
  });
});

/**
 * #2279 — a course entered late: it began two days ago, the medication was
 * added today, and the doses since are logged afterwards. The ledger holds no
 * row for a slot from before the medication was added, so the form found no
 * slot on those days and said "extra dose" at the scheduled minute itself.
 * The profile's zone differs from the device's (the suite runs in UTC), so
 * the typed time goes through the field's own conversion.
 */
describe("a past dose logged for a slot before the medication was added (#2279)", () => {
  for (const tz of ["America/New_York", "Etc/GMT+4"]) {
    it(`counts for its slot (${tz})`, async () => {
      const prisma = getPrismaClient();
      const user = await signedInUser(tz);
      const day = new Date(Date.now() - 2 * DAY_MS);
      const dayKey = userDayKey(day, tz);
      const med = await prisma.medication.create({
        data: {
          userId: user.id,
          name: "Amoxicillin",
          dose: "500mg",
          active: true,
          startsOn: new Date(`${dayKey}T00:00:00.000Z`),
          schedules: {
            create: {
              windowStart: "08:00",
              windowEnd: "08:00",
              timesOfDay: ["08:00", "20:00"],
              scheduleType: "SCHEDULED",
            },
          },
        },
      });

      // On time in the morning, two hours early in the evening.
      for (const [time, slotHm, kind] of [
        ["08:10", "08:00", "slot"],
        ["18:00", "20:00", "late"],
      ] as const) {
        const { ledger, slots } = await getFormDay(med.id, day, tz);
        // Nobody was expected to record these: no row, never a miss.
        expect(
          (ledger.rows as Array<{ timeOfDay: string }>).filter(
            (r) => r.timeOfDay === slotHm,
          ),
        ).toEqual([]);
        const takenAt = instantFromField(`${dayKey}T${time}`, tz)!;
        const attribution = attributeIntake({
          takenAt,
          slots,
          skipped: false,
          countNear: true,
        });
        expect(attribution).toMatchObject({ kind, slot: { slotHm } });
        const response = await postIntake(med.id, {
          skipped: false,
          takenAt,
          ...slotFieldsOf(attribution),
        });
        expect(response.status).toBe(201);
      }

      const { ledger, slots } = await getFormDay(med.id, day, tz);
      expect(slots).toEqual([]);
      expect(
        (ledger.rows as Array<{ kind: string; timeOfDay: string }>).map((r) => [
          r.kind,
          r.timeOfDay,
        ]),
      ).toEqual([
        ["slot", "08:00"],
        ["slot", "20:00"],
      ]);

      // Announced, and only sent when asked for.
      expect(SERVER_FEATURES).toContain(
        "medication.dose-history-earlier-slots",
      );
      expect(await getJson("dose-history", med.id)).not.toHaveProperty(
        "earlierSlots",
      );

      // The day before the course began has no slot to offer.
      const before = new Date(day.getTime() - DAY_MS);
      expect((await getFormDay(med.id, before, tz)).slots).toEqual([]);
    });
  }
});

/**
 * #2279 — a dose logged on the other side of midnight. The form read the
 * slots of the take's own day only, so 00:10 found no 23:30 dose and filed an
 * extra one.
 */
describe("a dose logged across midnight (#2279)", () => {
  const tz = "America/New_York";

  it.each([
    {
      slotHm: "23:30",
      takenHm: "00:10",
      slotDay: 0,
      takenDay: 1,
      then: "extra",
    },
    // The midnight dose of the take's own day is still open: late for that one.
    {
      slotHm: "00:00",
      takenHm: "23:50",
      slotDay: 1,
      takenDay: 0,
      then: "late",
    },
  ])(
    "$takenHm answers the $slotHm dose once",
    async ({ slotHm, takenHm, slotDay, takenDay, then }) => {
      const prisma = getPrismaClient();
      const user = await signedInUser(tz);
      const keyOf = (offset: number) =>
        shiftDateKey(userDayKey(new Date(Date.now() - 4 * DAY_MS), tz), offset);
      const med = await prisma.medication.create({
        data: {
          userId: user.id,
          name: "Amoxicillin",
          dose: "500mg",
          active: true,
          createdAt: new Date(Date.now() - 20 * DAY_MS),
          schedules: {
            create: {
              windowStart: slotHm,
              windowEnd: slotHm,
              timesOfDay: [slotHm],
              scheduleType: "SCHEDULED",
            },
          },
        },
      });
      const slot = instantFromField(`${keyOf(slotDay)}T${slotHm}`, tz)!;
      const takenAt = instantFromField(`${keyOf(takenDay)}T${takenHm}`, tz)!;
      const decide = async () => {
        const { slots, window } = await getFormDay(
          med.id,
          new Date(takenAt),
          tz,
        );
        return attributeIntake({
          takenAt,
          slots: slotsForTake(slots, window, takenAt),
          skipped: false,
          countNear: true,
        });
      };

      const attribution = await decide();
      expect(slotFieldsOf(attribution)).toEqual({ scheduledFor: slot });
      const response = await postIntake(med.id, {
        skipped: false,
        takenAt,
        ...slotFieldsOf(attribution),
      });
      expect(response.status).toBe(201);

      const { rows } = await getJson("dose-history", med.id);
      const taken = (
        rows as Array<{ kind: string; at: string; status: string }>
      ).filter((r) => r.kind === "ad_hoc" || r.status.startsWith("taken"));
      expect(taken).toEqual([
        expect.objectContaining({
          kind: "slot",
          at: slot,
          status: "taken_on_time",
        }),
      ]);

      // Answered: not offered to a second dose.
      const second = await decide();
      expect(second.kind).toBe(then);
      expect(Object.values(slotFieldsOf(second))).not.toContain(slot);
    },
  );
});

/**
 * #2279 — the form took the slot nearest to the typed time, so 14:30 with
 * 08:00 open and 18:00 to come settled the evening dose and left the morning
 * one to its reminder, for a take and for a skip.
 */
describe("a dose logged long after an open one of its day (#2279)", () => {
  const tz = "America/New_York";

  it.each([{ skipped: false }, { skipped: true }])(
    "08:00/18:00 at 14:30 is stored on 08:00, skipped $skipped",
    async ({ skipped }) => {
      const prisma = getPrismaClient();
      const user = await signedInUser(tz);
      const dayKey = userDayKey(new Date(Date.now() - 2 * DAY_MS), tz);
      const med = await prisma.medication.create({
        data: {
          userId: user.id,
          name: "Amoxicillin",
          dose: "500mg",
          active: true,
          createdAt: new Date(Date.now() - 20 * DAY_MS),
          schedules: {
            create: {
              windowStart: "08:00",
              windowEnd: "08:00",
              timesOfDay: ["08:00", "18:00"],
              scheduleType: "SCHEDULED",
            },
          },
        },
      });
      const takenAt = instantFromField(`${dayKey}T14:30`, tz)!;
      const morning = instantFromField(`${dayKey}T08:00`, tz)!;
      const { slots, window } = await getFormDay(med.id, new Date(takenAt), tz);
      const attribution = attributeIntake({
        takenAt,
        slots: slotsForTake(slots, window, takenAt),
        skipped,
        countNear: true,
      });
      // The line under the fields and the switch read this.
      expect(attribution).toMatchObject({
        kind: skipped ? "skip" : "late",
        slot: { slotHm: "08:00" },
      });
      const response = await postIntake(med.id, {
        skipped,
        takenAt,
        ...slotFieldsOf(attribution),
      });
      expect(response.status).toBe(201);

      const stored = await prisma.medicationIntakeEvent.findMany({
        where: {
          medicationId: med.id,
          OR: [{ takenAt: { not: null } }, { skipped: true }],
        },
        select: { scheduledFor: true, takenAt: true, skipped: true },
      });
      expect(stored).toEqual([
        {
          scheduledFor: new Date(morning),
          takenAt: skipped ? null : new Date(takenAt),
          skipped,
        },
      ]);
      const { ledger } = await getFormDay(med.id, new Date(takenAt), tz);
      const row = (
        ledger.rows as Array<{ at: string; status: string; kind: string }>
      ).filter((r) => r.at === morning);
      expect(row).toEqual([
        expect.objectContaining({
          kind: "slot",
          status: skipped ? "skipped" : "taken_late",
        }),
      ]);

      // Switched off, the same take is an extra dose.
      expect(
        slotFieldsOf(
          attributeIntake({
            takenAt,
            slots,
            skipped: false,
            countNear: false,
          }),
        ),
      ).toEqual({ extraDose: true });
    },
  );
});

/**
 * #2279 — which doses of the creation day a dose logged that day may mean:
 * before the medication was added they are like any other, after it they stand
 * behind the regular ones, and with none of those in reach they count after all.
 */
describe("a dose logged on the day the medication was added (#2279)", () => {
  const tz = "America/New_York";

  it.each([
    { times: ["12:00", "18:00"], at: "12:05", slotHm: "12:00", kind: "slot" },
    { times: ["08:00", "18:00"], at: "16:05", slotHm: "18:00", kind: "late" },
    { times: ["08:00"], at: "16:05", slotHm: "08:00", kind: "late" },
  ])(
    "$times at $at counts for $slotHm",
    async ({ times, at, slotHm, kind }) => {
      const prisma = getPrismaClient();
      const user = await signedInUser(tz);
      const dayKey = userDayKey(new Date(Date.now() - 2 * DAY_MS), tz);
      const med = await prisma.medication.create({
        data: {
          userId: user.id,
          name: "Amoxicillin",
          dose: "500mg",
          active: true,
          createdAt: new Date(instantFromField(`${dayKey}T16:00`, tz)!),
          schedules: {
            create: {
              windowStart: times[0],
              windowEnd: times[0],
              timesOfDay: times,
              scheduleType: "SCHEDULED",
            },
          },
        },
      });
      const takenAt = instantFromField(`${dayKey}T${at}`, tz)!;
      const { slots, window } = await getFormDay(med.id, new Date(takenAt), tz);
      const attribution = attributeIntake({
        takenAt,
        slots: slotsForTake(slots, window, takenAt),
        skipped: false,
        countNear: true,
      });
      expect(attribution).toMatchObject({ kind, slot: { slotHm } });
      const response = await postIntake(med.id, {
        skipped: false,
        takenAt,
        ...slotFieldsOf(attribution),
      });
      expect(response.status).toBe(201);
      const stored = await prisma.medicationIntakeEvent.findMany({
        where: { medicationId: med.id, takenAt: { not: null } },
        select: { scheduledFor: true },
      });
      expect(stored).toEqual([
        {
          scheduledFor: new Date(instantFromField(`${dayKey}T${slotHm}`, tz)!),
        },
      ]);
    },
  );
});
