/**
 * Readiness reads every input under the metric's plausibility bounds, the
 * newest-reading lookup included: it decides whether a damper is quiet, and
 * an impossible value stamped today must not make a type look current.
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { SleepNight } from "@/lib/analytics/sleep-night";
import { readNightVitals } from "@/lib/insights/derived/readiness-night";

import { makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const NOW = new Date("2026-06-10T09:00:00Z");

beforeEach(async () => {
  await truncateAllTables(prisma);
});

describe("readiness night read", () => {
  it("leaves an implausible reading out of each type's newest reading", async () => {
    const user = await makeUser({ timezone: "UTC" });
    await prisma.measurement.createMany({
      data: [
        {
          userId: user.id,
          type: "OXYGEN_SATURATION",
          value: 96,
          unit: "%",
          source: "MANUAL",
          measuredAt: new Date("2026-06-05T07:00:00Z"),
        },
        // A typo far outside 50 to 100 %, stamped this morning.
        {
          userId: user.id,
          type: "OXYGEN_SATURATION",
          value: 960,
          unit: "%",
          source: "MANUAL",
          measuredAt: new Date("2026-06-10T07:00:00Z"),
        },
      ],
    });
    const night = {
      night: "2026-06-10",
      measuredAt: new Date("2026-06-10T06:00:00Z"),
      awakeMinutes: 0,
      mainSession: {
        asleepMinutes: 420,
        end: new Date("2026-06-10T06:00:00Z"),
      },
    } as unknown as SleepNight;
    const read = await readNightVitals(
      user.id,
      [night],
      ["OXYGEN_SATURATION"],
      NOW,
      "UTC",
    );
    expect(read.latest.get("OXYGEN_SATURATION")?.toISOString()).toBe(
      "2026-06-05T07:00:00.000Z",
    );
  });
});
