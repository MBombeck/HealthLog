/**
 * An account that only takes medication as needed, read by the Coach against
 * real Postgres (#1817).
 *
 * Such an account has intake rows and no schedule. The medication read used
 * to leave as-needed medication out in its `where`, so no block was built and
 * the tool answered that the readings existed and it had no summary of them.
 * The unit suite proves the block; this proves the read behind it and the
 * tool result the model receives.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import { executeCoachTool } from "@/lib/ai/coach/tools/executor";
import {
  buildCoachDataInventory,
  renderDataInventory,
} from "@/lib/ai/coach/tools/inventory";
import { __resetCoachSnapshotCacheForTests } from "@/lib/ai/coach/snapshot";

vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: vi.fn(() => null),
}));

const DAY = 86_400_000;

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  __resetCoachSnapshotCacheForTests();
});

async function seedAsNeededOnly() {
  const prisma = getPrismaClient();
  const user = await prisma.user.create({
    data: {
      username: "as-needed-only",
      email: "as-needed-only@example.test",
      timezone: "UTC",
    },
  });
  const magnesium = await prisma.medication.create({
    data: {
      userId: user.id,
      name: "Magnesium",
      dose: "400 mg",
      asNeeded: true,
    },
  });
  const now = Date.now();
  const taken = [1, 3, 4, 9, 15, 22].map((d) => new Date(now - d * DAY));
  await prisma.medicationIntakeEvent.createMany({
    data: [
      ...taken.map((at) => ({
        userId: user.id,
        medicationId: magnesium.id,
        scheduledFor: at,
        takenAt: at,
      })),
      // Older than the 30-day window: not counted.
      {
        userId: user.id,
        medicationId: magnesium.id,
        scheduledFor: new Date(now - 60 * DAY),
        takenAt: new Date(now - 60 * DAY),
      },
    ],
  });
  return { user, taken };
}

describe("the Coach on an account with only as-needed intakes", () => {
  it("returns how often and when each medication was taken", async () => {
    const { user, taken } = await seedAsNeededOnly();

    const result = await executeCoachTool({
      userId: user.id,
      name: "get_medication_compliance",
      rawArguments: JSON.stringify({ window: "last30days" }),
    });

    expect(result.present).toBe(true);
    const day = (d: Date) => d.toISOString().slice(0, 10);
    expect(result.data).toEqual({
      compliance: {
        rate: null,
        takenWithoutSchedule: [
          {
            medication: "Magnesium",
            plan: "as_needed",
            takes: 6,
            firstDate: day(taken[5]),
            lastDate: day(taken[0]),
            lastDates: taken.slice(0, 5).map(day).reverse(),
          },
        ],
      },
    });
  });

  it("advertises the medication row as present", async () => {
    const { user } = await seedAsNeededOnly();
    const inventory = await buildCoachDataInventory(user.id, {
      sources: [],
      window: "last30days",
    });
    const line = renderDataInventory(inventory)
      .split("\n")
      .find((l) => l.startsWith("- medication compliance:"));
    expect(line).toContain("present");
    expect(line).toContain("get_medication_compliance");
  });
});
