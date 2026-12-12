/**
 * #2013 — the HRV rule against real Postgres: the account's HRV measure is
 * RMSSD whenever it has any RMSSD reading and SDNN only without, read through
 * the live-reading descent the assessment and the MCP reads share. With the
 * recovery module off, RMSSD stands in only for an account without SDNN, as
 * the dashboard's summary gate keeps it.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import {
  hrvMetricStatusMeta,
  readPrimaryHrvMeasure,
} from "@/lib/measurements/hrv-measure-read";
import { metricStatusMetaForUser } from "@/lib/insights/metric-status";
import { getMetricStatusMeta } from "@/lib/insights/metric-status-registry";
import type { MeasurementType } from "@/generated/prisma/client";

const USER_ID = "user-hrv-measure-rule";

async function reading(type: MeasurementType, value: number, daysAgo: number) {
  await getPrismaClient().measurement.create({
    data: {
      userId: USER_ID,
      type,
      value,
      unit: "ms",
      measuredAt: new Date(Date.now() - daysAgo * 86_400_000),
    },
  });
}

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  await getPrismaClient().user.create({
    data: {
      id: USER_ID,
      username: "hrv-measure-rule",
      email: "hrv-measure-rule@example.test",
      timezone: "UTC",
    },
  });
});

describe("the account's HRV measure (#2013)", () => {
  it("is SDNN without RMSSD, and RMSSD as soon as there is any", async () => {
    expect(await readPrimaryHrvMeasure(USER_ID)).toBeNull();

    await reading("HEART_RATE_VARIABILITY", 72, 2);
    expect(await readPrimaryHrvMeasure(USER_ID)).toBe("HEART_RATE_VARIABILITY");

    // An older RMSSD night still makes RMSSD the account's HRV: the rule
    // asks whether there is any, not which is newer or more frequent.
    await reading("HRV_RMSSD", 48, 30);
    expect(await readPrimaryHrvMeasure(USER_ID)).toBe("HRV_RMSSD");
  });

  it("ignores a deleted RMSSD reading", async () => {
    await reading("HEART_RATE_VARIABILITY", 72, 2);
    await reading("HRV_RMSSD", 48, 1);
    await getPrismaClient().measurement.updateMany({
      where: { userId: USER_ID, type: "HRV_RMSSD" },
      data: { deletedAt: new Date() },
    });
    expect(await readPrimaryHrvMeasure(USER_ID)).toBe("HEART_RATE_VARIABILITY");
  });

  it("keeps to SDNN with recovery off unless there is no SDNN", async () => {
    await getPrismaClient().user.update({
      where: { id: USER_ID },
      data: { modulePreferencesJson: { recovery: false } },
    });
    await reading("HRV_RMSSD", 48, 1);
    expect(await readPrimaryHrvMeasure(USER_ID)).toBe("HRV_RMSSD");
    await reading("HEART_RATE_VARIABILITY", 72, 1);
    expect(await readPrimaryHrvMeasure(USER_ID)).toBe("HEART_RATE_VARIABILITY");
  });

  it("assesses the measure the HRV page leads with, by its name", async () => {
    const meta = getMetricStatusMeta("HEART_RATE_VARIABILITY")!;
    await reading("HEART_RATE_VARIABILITY", 72, 2);
    await reading("HRV_RMSSD", 48, 1);
    expect(await metricStatusMetaForUser(USER_ID, meta)).toEqual(
      hrvMetricStatusMeta(meta, "HRV_RMSSD"),
    );
    expect((await metricStatusMetaForUser(USER_ID, meta)).displayName).toBe(
      "Heart-rate variability (RMSSD)",
    );

    const pulse = getMetricStatusMeta("RESTING_HEART_RATE")!;
    expect(await metricStatusMetaForUser(USER_ID, pulse)).toBe(pulse);
  });
});
