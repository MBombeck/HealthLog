/**
 * A plan counted from the last dose has a slot at every take. The take
 * answers it however it was stored: skipped in the morning and recorded as
 * an extra dose the same evening, the dose just taken came back as the next
 * one, overdue at the minute it was taken. A late take pinned to the open
 * slot went the same way.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";

const { loadNextDoses, nextDueFields } =
  await import("@/lib/medications/dose-state/next-dose");
const { DOSE_LEDGER_MEDICATION_INCLUDE, loadDoseLedger } =
  await import("@/lib/medications/dose-state/ledger");
const { COMPLIANCE_MEDICATION_INCLUDE } =
  await import("@/lib/medications/adherence");
const { buildCompliancePayload } =
  await import("@/lib/medications/compliance-payload");
const { loadReminderSlots } =
  await import("@/lib/medications/scheduling/reminder-slots");

const { readTodayIntakes } = await import("@/lib/medications/intake-today");
const { buildMedsTodayBlock } = await import("@/lib/dashboard/meds-today");
const { liveActivityEndState } =
  await import("@/lib/notifications/live-activity-answered");

const TZ = "Europe/Berlin";
const at = (iso: string) => new Date(iso);
const TAKEN = "2026-07-22T18:39:00Z";

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

const before = {
  scheduledFor: at("2026-07-15T07:00:00Z"),
  takenAt: at("2026-07-15T07:00:00Z"),
  source: "WEB" as const,
};
const openRow = {
  scheduledFor: at("2026-07-22T07:00:00Z"),
  takenAt: null,
  source: "REMINDER" as const,
};
const skip = {
  scheduledFor: at("2026-07-22T08:58:57Z"),
  takenAt: null,
  skipped: true,
  source: "API" as const,
};
const take = { takenAt: at(TAKEN), source: "WEB" as const };
const extra = {
  ...take,
  scheduledFor: at(TAKEN),
  attributionSource: "USER_PIN" as const,
};

describe("a dose taken on a plan counted from the last one", () => {
  it.each([
    [
      "as the plan's dose",
      [before, openRow, { ...take, scheduledFor: at(TAKEN) }],
    ],
    ["as an extra dose", [before, openRow, extra]],
    ["as an extra dose after a skip", [before, openRow, skip, extra]],
    [
      "pinned to the open slot",
      [
        before,
        {
          ...take,
          scheduledFor: openRow.scheduledFor,
          attributionSource: "USER_PIN" as const,
        },
      ],
    ],
  ])("is not asked for again, recorded %s", async (_name, rows) => {
    const prisma = getPrismaClient();
    const user = await prisma.user.create({
      data: {
        username: "own-slot",
        email: "own-slot@example.test",
        timezone: TZ,
      },
    });
    const { id } = await prisma.medication.create({
      data: {
        userId: user.id,
        name: "Weekly",
        dose: "1",
        startsOn: at("2026-07-01T00:00:00Z"),
        createdAt: at("2026-07-01T00:00:00Z"),
        schedules: {
          create: {
            windowStart: "09:00",
            windowEnd: "10:00",
            timesOfDay: ["09:00"],
            rollingIntervalDays: 7,
          },
        },
        intakeEvents: { create: rows.map((r) => ({ ...r, userId: user.id })) },
      },
    });
    const medication = await prisma.medication.findUniqueOrThrow({
      where: { id },
      include: DOSE_LEDGER_MEDICATION_INCLUDE,
    });

    for (const now of [
      "2026-07-22T18:40:00Z",
      "2026-07-23T08:00:00Z",
      "2026-07-26T12:00:00Z",
    ].map(at)) {
      vi.setSystemTime(now);
      const next = await loadNextDoses({
        userId: user.id,
        userTz: TZ,
        now,
        medications: [medication],
      });
      expect(nextDueFields(next.get(id) ?? null)).toMatchObject({
        nextDueAt: "2026-07-29T07:00:00.000Z",
        nextDueOverdue: false,
      });

      const ledger = await loadDoseLedger({
        medication,
        userId: user.id,
        userTz: TZ,
        from: at("2026-07-10T00:00:00Z"),
        to: now,
        now,
      });
      const onTake = ledger.rows.filter((r) => r.at.getTime() === +at(TAKEN));
      expect(onTake.map((r) => [r.kind, r.status])).toEqual([
        ["slot", "taken_on_time"],
      ]);
      expect(
        ledger.rows.filter((r) => ["upcoming", "missed"].includes(r.status)),
      ).toEqual([]);
    }

    // The row put down for 09:00 no longer asks for the dose, and the day
    // counts the one that was taken.
    const evening = at("2026-07-22T18:40:00Z");
    vi.setSystemTime(evening);
    const today = await readTodayIntakes({ userId: user.id, userTz: TZ });
    expect(today.filter((r) => r.status === "pending")).toEqual([]);
    expect(today.filter((r) => r.status === "taken")).toHaveLength(1);
    expect(
      await buildMedsTodayBlock(prisma, user.id, TZ, evening),
    ).toMatchObject({ takenToday: 1, nextDueOverdue: false });
    vi.setSystemTime(at("2026-07-26T12:00:00Z"));

    const { compliance30 } = await buildCompliancePayload(
      await prisma.medication.findUniqueOrThrow({
        where: { id },
        include: COMPLIANCE_MEDICATION_INCLUDE,
      }),
      user.id,
      TZ,
    );
    expect(compliance30).toMatchObject({ taken: 2, missed: 0 });

    const reminders = await loadReminderSlots(
      prisma,
      await prisma.medication.findUniqueOrThrow({
        where: { id },
        include: { schedules: true, scheduleRevisions: true, pauseEras: true },
      }),
      TZ,
      at("2026-07-23T08:00:00Z"),
    );
    expect(reminders.remindable).toEqual([]);
  });

  it("stays on the list with its state while it is open", async () => {
    const prisma = getPrismaClient();
    const user = await prisma.user.create({
      data: { username: "open", email: "open@example.test", timezone: TZ },
    });
    await prisma.medication.create({
      data: {
        userId: user.id,
        name: "Weekly",
        dose: "1",
        startsOn: at("2026-07-01T00:00:00Z"),
        createdAt: at("2026-07-01T00:00:00Z"),
        schedules: {
          create: {
            windowStart: "09:00",
            windowEnd: "10:00",
            timesOfDay: ["09:00"],
            rollingIntervalDays: 7,
          },
        },
        intakeEvents: { create: [{ ...before, userId: user.id }] },
      },
    });
    const now = at("2026-07-22T07:10:00Z");
    vi.setSystemTime(now);
    expect(await readTodayIntakes({ userId: user.id, userTz: TZ })).toEqual([
      expect.objectContaining({
        scheduledAt: "2026-07-22T07:00:00.000Z",
        status: "pending",
        state: "due",
      }),
    ]);
    expect(await buildMedsTodayBlock(prisma, user.id, TZ, now)).toMatchObject({
      scheduledToday: 1,
      takenToday: 0,
    });
  });

  it.each([
    // As the card's "Taken" stores it: on the open row, an hour early.
    ["on the open row", true],
    ["beside the open row", false],
  ])("is done at once when taken an hour early, %s", async (_name, onRow) => {
    const prisma = getPrismaClient();
    const user = await prisma.user.create({
      data: { username: "early", email: "early@example.test", timezone: TZ },
    });
    const { id } = await prisma.medication.create({
      data: {
        userId: user.id,
        name: "Weekly",
        dose: "1",
        startsOn: at("2026-07-01T00:00:00Z"),
        createdAt: at("2026-07-01T00:00:00Z"),
        schedules: {
          create: {
            windowStart: "09:00",
            windowEnd: "10:00",
            timesOfDay: ["09:00"],
            rollingIntervalDays: 7,
          },
        },
        intakeEvents: {
          create: [before, openRow].map((r) => ({ ...r, userId: user.id })),
        },
      },
    });
    const activity = { medicationId: id, slotInstant: openRow.scheduledFor };
    const early = at("2026-07-22T06:00:00Z");
    vi.setSystemTime(early);
    expect(await liveActivityEndState(user.id, activity)).toBeNull();

    if (onRow) {
      await prisma.medicationIntakeEvent.updateMany({
        where: { medicationId: id, takenAt: null },
        data: { takenAt: early, source: "WEB" },
      });
    } else {
      await prisma.medicationIntakeEvent.create({
        data: {
          userId: user.id,
          medicationId: id,
          scheduledFor: early,
          takenAt: early,
          source: "WEB",
        },
      });
    }

    for (const now of ["06:05", "06:59", "07:05"]) {
      vi.setSystemTime(at(`2026-07-22T${now}:00Z`));
      const { compliance30, complianceDisplay } = await buildCompliancePayload(
        await prisma.medication.findUniqueOrThrow({
          where: { id },
          include: COMPLIANCE_MEDICATION_INCLUDE,
        }),
        user.id,
        TZ,
      );
      expect(compliance30, now).toMatchObject({ taken: 2, missed: 0 });
      expect(complianceDisplay?.currentDose.status, now).toBe("upcoming");
      expect(complianceDisplay?.currentCycle.nextDueAt, now).toEqual(
        at("2026-07-29T07:00:00Z"),
      );
      expect(await liveActivityEndState(user.id, activity), now).not.toBeNull();
    }
  });
});
