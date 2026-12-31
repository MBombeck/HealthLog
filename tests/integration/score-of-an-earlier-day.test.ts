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
