/**
 * Logging a dose re-anchors a booster reminder on the LATEST dose of its
 * antigen. The dose date is a calendar date stored at UTC midnight, which is
 * the evening before west of UTC, so the next booster came due a day early
 * there; and a transcribed older dose once anchored the reminder on itself
 * even when a newer dose was already in the history (#2072).
 */
import { describe, expect, it, vi } from "vitest";

import type { Prisma } from "@/generated/prisma/client";
import { satisfyBoostersForDose } from "@/lib/vaccinations/satisfy-matching";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";

const TZ = "America/New_York";

interface FakeDose {
  id: string;
  occurredAt: Date;
  antigenSlug: string | null;
  customVaccineId: string | null;
}

function fakeTx(doses: FakeDose[]) {
  const updates: Array<Record<string, unknown>> = [];
  const reminder = {
    id: "reminder-1",
    userId: "u1",
    vaccinationAntigen: "tetanus",
    intervalDays: 3650,
    rrule: null,
    anchorDate: new Date("2016-03-10T05:00:00.000Z"),
    notifyHour: 9,
    nextDueAt: new Date("2026-03-07T14:00:00.000Z"),
    lastSatisfiedAt: null,
    lastSkippedAt: null,
    createdAt: new Date("2016-03-10T05:00:00.000Z"),
    endsOn: null,
  };
  const tx = {
    measurementReminder: {
      findMany: vi.fn(async () => [reminder]),
      updateMany: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        updates.push(data);
        return { count: 1 };
      }),
    },
    measurementReminderEvent: { create: vi.fn(async () => ({})) },
    customVaccine: { findMany: vi.fn(async () => []) },
    // Newest first, as the query orders it.
    vaccinationRecord: {
      findMany: vi.fn(async () =>
        [...doses].sort(
          (a, b) => b.occurredAt.getTime() - a.occurredAt.getTime(),
        ),
      ),
    },
  };
  return { tx: tx as unknown as Prisma.TransactionClient, updates };
}

function tetanusDose(id: string, day: string): FakeDose {
  return {
    id,
    occurredAt: new Date(`${day}T00:00:00.000Z`),
    antigenSlug: "tetanus",
    customVaccineId: null,
  };
}

describe("satisfyBoostersForDose", () => {
  it("counts the next interval from the dose's own date west of UTC", async () => {
    const dose = tetanusDose("d1", "2026-03-10");
    const { tx, updates } = fakeTx([dose]);
    const result = await satisfyBoostersForDose(tx, "u1", dose, TZ);
    // Ten years of days after 10 March, on the person's calendar.
    expect(userDayKey(updates[0].nextDueAt as Date, TZ)).toBe(
      shiftDateKey("2026-03-10", 3650),
    );
    expect(updates[0].lastSatisfiedAt).toEqual(
      startOfLocalDayKey("2026-03-10", TZ),
    );
    expect(result.primaryReminderId).toBe("reminder-1");
  });

  it("counts from the latest dose when an older one is transcribed after it", async () => {
    const latest = tetanusDose("d-latest", "2026-03-10");
    const older = tetanusDose("d-older", "2009-05-02");
    const { tx, updates } = fakeTx([latest, older]);
    const result = await satisfyBoostersForDose(tx, "u1", older, TZ);
    expect(updates[0].lastSatisfiedAt).toEqual(
      startOfLocalDayKey("2026-03-10", TZ),
    );
    // The older dose did not settle the booster; the latest one did.
    expect(result.satisfiedReminderIds).toEqual([]);
    expect(result.primaryReminderId).toBeNull();
  });
});
