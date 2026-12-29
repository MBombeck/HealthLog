/**
 * Which medications the Telegram bot may offer a dose for or record one
 * against: tracked and active, with the Medications module on, and not past
 * the end of the course on the person's clock. A course that has not started
 * yet stays.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  findMany: vi.fn(),
  findFirst: vi.fn(),
  moduleOn: vi.fn(),
  slot: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    medication: { findMany: db.findMany, findFirst: db.findFirst },
  },
}));
vi.mock("@/lib/medications/scheduling/slot-upsert", () => ({
  resolveSlotForWriteByBand: db.slot,
}));
vi.mock("@/lib/modules/gate", () => ({ isModuleEnabled: db.moduleOn }));

import {
  findTelegramDoseMedication,
  listTelegramDoseMedications,
  telegramDoseButtons,
} from "@/lib/telegram-dose-medications";

const DAY_MS = 24 * 60 * 60 * 1000;
const day = (offset: number) => new Date(Date.now() + offset * DAY_MS);

const CHRONIC = {
  id: "chronic",
  name: "Ramipril",
  dose: "5 mg",
  active: true,
  startsOn: null,
  endsOn: null,
  endedAt: null,
};
const ENDED = {
  ...CHRONIC,
  id: "ended",
  startsOn: day(-12),
  endsOn: day(-2),
};
const ENDED_NOW = {
  ...CHRONIC,
  id: "ended-now",
  startsOn: day(-12),
  endsOn: day(0),
  endedAt: new Date(Date.now() - 60_000),
};
const UPCOMING = { ...CHRONIC, id: "upcoming", startsOn: day(3) };

beforeEach(() => {
  vi.clearAllMocks();
  db.moduleOn.mockResolvedValue(true);
});

describe("listTelegramDoseMedications", () => {
  it("leaves an ended course out and keeps a current or upcoming one", async () => {
    db.findMany.mockResolvedValue([CHRONIC, ENDED, ENDED_NOW, UPCOMING]);
    const listed = await listTelegramDoseMedications("user-1", "Europe/Berlin");
    expect(listed.map((m) => m.id)).toEqual(["chronic", "upcoming"]);
    expect(db.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "user-1", active: true, trackIntake: true },
      }),
    );
  });

  it("offers nothing with the Medications module off", async () => {
    db.moduleOn.mockResolvedValue(false);
    expect(await listTelegramDoseMedications("user-1", null)).toEqual([]);
    expect(db.moduleOn).toHaveBeenCalledWith("user-1", "medications");
    expect(db.findMany).not.toHaveBeenCalled();
  });
});

describe("findTelegramDoseMedication", () => {
  it("resolves a current course", async () => {
    db.findMany.mockResolvedValue([CHRONIC]);
    const found = await findTelegramDoseMedication("user-1", null, {
      id: "chronic",
    });
    expect(found?.id).toBe("chronic");
    expect(db.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "chronic",
          userId: "user-1",
          active: true,
          trackIntake: true,
        },
      }),
    );
  });

  it("refuses an ended course", async () => {
    db.findMany.mockResolvedValue([ENDED_NOW]);
    expect(
      await findTelegramDoseMedication("user-1", "Europe/Berlin", {
        id: "ended-now",
      }),
    ).toBeNull();
  });

  it("finds the current course beside an ended one of the same name", async () => {
    db.findMany.mockResolvedValue([ENDED, CHRONIC]);
    const found = await findTelegramDoseMedication("user-1", "Europe/Berlin", {
      name: { equals: "ramipril", mode: "insensitive" },
    });
    expect(found?.id).toBe("chronic");
  });

  it("judges the course at the dose's own slot", async () => {
    // The last evening dose, confirmed after midnight once the course ended.
    db.findMany.mockResolvedValue([ENDED_NOW]);
    const found = await findTelegramDoseMedication(
      "user-1",
      "Europe/Berlin",
      { id: "ended-now" },
      new Date(Date.now() - 3 * 60 * 60 * 1000),
    );
    expect(found?.id).toBe("ended-now");
  });

  it("refuses everything with the Medications module off", async () => {
    db.moduleOn.mockResolvedValue(false);
    expect(
      await findTelegramDoseMedication("user-1", null, { id: "chronic" }),
    ).toBeNull();
    expect(db.findMany).not.toHaveBeenCalled();
  });
});

describe("telegramDoseButtons", () => {
  const plan = {
    id: "a",
    timesOfDay: ["08:00"],
    windowStart: "08:00",
    windowEnd: "09:00",
    rrule: "FREQ=DAILY",
    rollingIntervalDays: null,
    scheduleType: "SCHEDULED",
    dose: "2 tablets",
    unitsPerDose: 2,
  };
  const label = async (slotInstant: Date | null) => {
    db.slot.mockResolvedValue({ slotInstant });
    db.findMany.mockResolvedValue([
      {
        ...CHRONIC,
        dose: "1 tablets",
        unitsPerDose: 1,
        oneShot: false,
        createdAt: new Date("2025-01-01T00:00:00Z"),
        schedules: [plan],
        scheduleRevisions: [],
        courses: [],
      },
    ]);
    const [row] = await telegramDoseButtons(
      { id: "user-1", timezone: "Europe/Berlin" },
      "en",
      [CHRONIC],
      ":umid:7",
    );
    expect(row![0]!.callback_data).toBe("add:chronic:umid:7");
    return row![0]!.text.replaceAll("\u00a0", " ");
  };

  it("names the amount of the slot a tap records", async () => {
    expect(await label(new Date("2026-01-13T07:00:00Z"))).toBe(
      "Ramipril (2 tablets)",
    );
  });

  it("names the medication's own where a tap lands on no slot", async () => {
    expect(await label(null)).toBe("Ramipril (1 tablet)");
  });
});
