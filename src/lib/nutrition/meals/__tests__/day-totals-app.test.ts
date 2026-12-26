/**
 * A day's Health Connect totals name the app they were summed from. With two
 * apps writing the same meals that is the question a person has about the
 * day, and the write is the only place that knows.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { writeNutrientDayTotals } = vi.hoisted(() => ({
  writeNutrientDayTotals: vi.fn(
    async (_u: string, _s: string, entries: Array<{ index: number }>) => ({
      statuses: entries.map((e) => ({ index: e.index, status: "updated" })),
    }),
  ),
}));
vi.mock("@/lib/nutrients/day-total-write", () => ({
  writeNutrientDayTotals,
  confirmTotals: vi.fn(),
}));

import type { PrismaClient } from "@/generated/prisma/client";

import { refreshHealthConnectDayTotals } from "../day-totals";

const DAY = "2026-12-01";

function meal(sourceApp: string | null, energy: number, hour: number) {
  return {
    occurredAt: new Date(`${DAY}T${String(hour).padStart(2, "0")}:00:00.000Z`),
    sourceApp,
    nutrients: { energy },
  };
}

interface Stored {
  day: string;
  nutrient: string;
  amount: number;
  externalSourceVersion: string | null;
}

async function refresh(
  meals: ReturnType<typeof meal>[],
  stored: Stored[],
): Promise<Array<{ nutrient: string; amount: number; app: string | null }>> {
  const db = {
    mealEntry: { findMany: vi.fn(async () => meals) },
    nutrientIntakeDay: { findMany: vi.fn(async () => stored) },
  } as unknown as PrismaClient;
  await refreshHealthConnectDayTotals(db, "user-1", "UTC", new Set([DAY]));
  const entries = writeNutrientDayTotals.mock
    .calls[0]?.[2] as unknown as Array<{
    nutrient: string;
    amount: number;
    externalSourceVersion: string | null;
  }>;
  return entries.map((e) => ({
    nutrient: e.nutrient,
    amount: e.amount,
    app: e.externalSourceVersion,
  }));
}

beforeEach(() => {
  writeNutrientDayTotals.mockClear();
});

describe("the app behind a day's Health Connect totals", () => {
  it("is the one with the most meals, and only its meals are summed", async () => {
    expect(
      await refresh(
        [
          meal("com.sbs.diet", 400, 8),
          meal("com.sbs.diet", 600, 12),
          meal("com.yazio.android", 990, 12),
        ],
        [],
      ),
    ).toEqual([{ nutrient: "energy", amount: 1000, app: "com.sbs.diet|" }]);
  });

  it("is written when only the app changed", async () => {
    expect(
      await refresh(
        [meal("com.sbs.diet", 400, 8)],
        [
          {
            day: DAY,
            nutrient: "energy",
            amount: 400,
            externalSourceVersion: "com.yazio.android|",
          },
        ],
      ),
    ).toEqual([{ nutrient: "energy", amount: 400, app: "com.sbs.diet|" }]);
  });

  it("goes with the last meal, and a meal without an app names none", async () => {
    const stored = {
      day: DAY,
      nutrient: "energy",
      amount: 400,
      externalSourceVersion: "com.sbs.diet|",
    };
    expect(await refresh([], [stored])).toEqual([
      { nutrient: "energy", amount: 0, app: null },
    ]);
    writeNutrientDayTotals.mockClear();
    expect(await refresh([meal(null, 300, 8)], [])).toEqual([
      { nutrient: "energy", amount: 300, app: null },
    ]);
  });

  it("writes nothing for a day that already holds the amount from that app", async () => {
    expect(
      await refresh(
        [meal("com.sbs.diet", 400, 8)],
        [
          {
            day: DAY,
            nutrient: "energy",
            amount: 400,
            externalSourceVersion: "com.sbs.diet|",
          },
        ],
      ),
    ).toEqual([]);
  });
});
