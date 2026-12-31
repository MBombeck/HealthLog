/**
 * A score of an earlier day is not today's, whoever worked it out: the value,
 * the start page's ring and the briefing agree.
 */
import { beforeEach, expect, it } from "vitest";
import type { MeasurementSource } from "@/generated/prisma/client";
import { buildScoreRingsBlock } from "@/lib/dashboard/score-rings";
import { detectDerivedBriefingSignals } from "@/lib/insights/derived-briefing";
import { loadBaselineProfile } from "@/lib/insights/derived";
import { resolveModuleMap } from "@/lib/modules/gate";
import { mapReadiness, type MappedMeasurement } from "@/lib/oura/map";
import {
  mapNightlyRecharge,
  type MappedMeasurement as PolarMeasurement,
} from "@/lib/polar/map";
import { makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const NOW = new Date("2026-06-10T10:00:00.000Z");

beforeEach(async () => {
  await truncateAllTables(prisma);
});

async function readAfter(source: MeasurementSource, mornings: string[]) {
  const user = await makeUser({ timezone: "Europe/Berlin" });
  await prisma.measurement.createMany({
    data: mornings.map((day) => ({
      userId: user.id,
      type: "RECOVERY_SCORE" as const,
      source,
      value: 30,
      unit: "score",
      measuredAt: new Date(`${day}T05:00:00.000Z`),
    })),
  });
  const profile = await loadBaselineProfile(prisma, user.id);
  const [ring] = await buildScoreRingsBlock(
    prisma,
    user.id,
    ["RECOVERY_SCORE"],
    await resolveModuleMap(user.id),
    NOW,
    null,
  );
  return {
    ring,
    briefing: await detectDerivedBriefingSignals(user.id, profile, NOW),
  };
}

it.each(["WHOOP", "OURA"] as const)(
  "%s: a recovery three days old has no band and no word in the briefing",
  async (source) => {
    const { ring, briefing } = await readAfter(source, [
      "2026-06-05",
      "2026-06-06",
      "2026-06-07",
    ]);
    expect(ring).toMatchObject({
      score: 30,
      band: null,
      fresh: false,
      asOfDay: "2026-06-07",
    });
    expect(briefing).toBeNull();
  },
);

it("this morning's recovery is today's ring and may be named", async () => {
  const { ring, briefing } = await readAfter("WHOOP", [
    "2026-06-08",
    "2026-06-09",
    "2026-06-10",
  ]);
  expect(ring).toMatchObject({ band: "red", fresh: true });
  expect(briefing?.signals.map((s) => s.sourceMetric)).toEqual(["recovery"]);
});

/** The ring at `now` after a device's own mapper wrote four nights. */
async function ringFromMapper(
  source: "OURA" | "POLAR",
  timezone: string,
  now: Date,
  stamp?: (day: string) => string | undefined,
) {
  const user = await makeUser({ timezone });
  const days = ["2026-06-07", "2026-06-08", "2026-06-09", "2026-06-10"];
  const rows = days.flatMap(
    (day, i): (MappedMeasurement | PolarMeasurement)[] =>
      source === "POLAR"
        ? mapNightlyRecharge(
            { date: day, nightly_recharge_status: 3 + (i % 4) } as never,
            timezone,
          )
        : mapReadiness(
            { id: day, day, score: 60 + i, timestamp: stamp?.(day) } as never,
            timezone,
          ),
  );
  await prisma.measurement.createMany({
    data: rows
      .filter((row) => row.type === "RECOVERY_SCORE")
      .map(({ value, unit, measuredAt }) => ({
        userId: user.id,
        type: "RECOVERY_SCORE" as const,
        source,
        value,
        unit,
        measuredAt,
      })),
  });
  const [ring] = await buildScoreRingsBlock(
    prisma,
    user.id,
    ["RECOVERY_SCORE"],
    await resolveModuleMap(user.id),
    now,
    null,
  );
  return ring;
}

/** `hour` o'clock on 10 June in `timezone` (whole-hour summer offsets). */
const OFFSET = {
  "Europe/Berlin": 2,
  "America/New_York": -4,
  "America/Los_Angeles": -7,
  "Asia/Tokyo": 9,
} as const;
const at = (timezone: keyof typeof OFFSET, hour: number) =>
  new Date(Date.UTC(2026, 5, 10, hour - OFFSET[timezone], 30));

const midnightUtc = (day: string) => `${day}T00:00:00+00:00`;

it.each(
  (Object.keys(OFFSET) as (keyof typeof OFFSET)[]).flatMap((timezone) =>
    [7, 11, 13, 23].flatMap((hour) => [
      { timezone, hour, source: "POLAR" as const, stamp: undefined },
      { timezone, hour, source: "OURA" as const, stamp: undefined },
      { timezone, hour, source: "OURA" as const, stamp: midnightUtc },
    ]),
  ),
)(
  "$source dates by calendar day: today's score is today's at $hour:30 in $timezone",
  async ({ timezone, hour, source, stamp }) => {
    const now = at(timezone, hour);
    const ring = await ringFromMapper(source, timezone, now, stamp);
    expect(ring).toMatchObject({ fresh: true, asOfDay: "2026-06-10" });
    expect(ring.band).not.toBeNull();
    expect(ring.score).toBe(source === "OURA" ? 63 : 100);
  },
);

it("names no day ahead of the person's own after an evening run", async () => {
  const user = await makeUser({ timezone: "America/Los_Angeles" });
  await prisma.measurement.create({
    data: {
      userId: user.id,
      type: "RECOVERY_SCORE",
      source: "COMPUTED",
      value: 70,
      unit: "score",
      measuredAt: new Date("2026-06-10T12:00:00.000Z"),
    },
  });
  const [ring] = await buildScoreRingsBlock(
    prisma,
    user.id,
    ["RECOVERY_SCORE"],
    await resolveModuleMap(user.id),
    at("America/Los_Angeles", 21),
    null,
  );
  expect(ring).toMatchObject({ fresh: true, asOfDay: "2026-06-10" });
});
