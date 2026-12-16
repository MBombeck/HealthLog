/**
 * Garmin's readings through the day against Postgres, past the sync: the
 * dense fold, the readers and the backup.
 *
 * The readings come from real Garmin answers of one day (heart rate, SpO2,
 * overnight HRV; `tests/fixtures/garmin/`), mapped by the production mappers
 * and moved to the day each test needs.
 *
 *   - Readings older than the retention window fold to hourly means under
 *     GARMIN, as Health Connect's do; the night's SpO2 and HRV values Garmin
 *     sends as summaries are not samples and stay; writing the same old
 *     readings again inserts nothing.
 *   - The pulse chart's day read shows the heart-rate readings, and the
 *     night read of the sleep view draws the HRV and SpO2 readings as lines.
 *   - A backup holds the readings and a restore brings each back once; the
 *     next sync over the restored days writes nothing twice.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import type { MeasurementType } from "@/generated/prisma/client";
import { encrypt } from "@/lib/crypto";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { parseBackupPayload } from "@/lib/validations/backup";
import { runDenseIntradayRetention } from "@/lib/measurements/dense-intraday-retention";
import { cleanupExpiredMeasurementTombstones } from "@/lib/jobs/measurement-tombstone-cleanup";
import { TOMBSTONE_RETENTION_DAYS } from "@/lib/auth/native-client";
import { loadIntradayPulse } from "@/lib/analytics/intraday-pulse-io";
import { loadIntradayVital } from "@/lib/analytics/intraday-vital-io";
import { readNightOverlays } from "@/lib/sleep/night-overlays";
import {
  garminIntradayExternalId,
  mapGarminHeartRateDay,
  mapGarminHrvDay,
  mapGarminSpo2Day,
  writeGarminIntraday,
  type GarminIntradayResource,
} from "@/lib/garmin/intraday";
import type { GarminMappedMeasurement } from "@/lib/garmin/map";
import type {
  GarminDailyHeartRate,
  GarminHrvDay,
  GarminSpo2Day,
} from "@/lib/garmin/wire-types";

import { makeUser } from "../kit/factories";
import { cookieJar, headerJar } from "./mock-next-headers";
import { POST as RESTORE } from "./restore-job-driver";
import { getPrismaClient, truncateAllTables } from "./setup";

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
      set: (name: string, value: string) => cookieJar.set(name, value),
      delete: (name: string) => cookieJar.delete(name),
    })),
  };
});

vi.mock("@/lib/cache/invalidate", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/cache/invalidate")>();
  return { ...actual, invalidateUserData: vi.fn() };
});

const prisma = getPrismaClient();
const DAY_MS = 86_400_000;
const FIXTURE_DAY = "2026-12-03";
const FIXTURES = join(process.cwd(), "tests/fixtures/garmin");

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURES, name), "utf8")) as T;
}

/** UTC midnight `days` before today, as a day key. */
function dayKeyAgo(days: number): string {
  return new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS - days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** Readings of the recorded day, moved to `day` and keyed on the new instants. */
function moved(
  rows: GarminMappedMeasurement[],
  resource: GarminIntradayResource,
  day: string,
): GarminMappedMeasurement[] {
  const delta =
    Date.parse(`${day}T00:00:00Z`) - Date.parse(`${FIXTURE_DAY}T00:00:00Z`);
  return rows.map((r) => {
    const at = new Date(r.measuredAt.getTime() + delta);
    return {
      ...r,
      measuredAt: at,
      externalId: garminIntradayExternalId(resource, at),
    };
  });
}

/** The recorded day's readings of all three kinds, moved to `day`. */
function readingsOn(day: string) {
  return {
    heartRate: moved(
      mapGarminHeartRateDay(
        fixture<GarminDailyHeartRate>("daily-heart-rate.json"),
        FIXTURE_DAY,
      ),
      "heartRate",
      day,
    ),
    spo2: moved(
      mapGarminSpo2Day(fixture<GarminSpo2Day>("spo2-day.json"), FIXTURE_DAY),
      "spo2",
      day,
    ),
    hrv: moved(
      mapGarminHrvDay(fixture<GarminHrvDay>("hrv-day.json"), FIXTURE_DAY),
      "hrvReadings",
      day,
    ),
  };
}

function all(r: ReturnType<typeof readingsOn>) {
  return [...r.heartRate, ...r.spo2, ...r.hrv];
}

/** The night's summary values Garmin's other resources write. */
async function nightSummaries(userId: string, day: string) {
  const wake = new Date(`${day}T09:26:36Z`);
  await prisma.measurement.createMany({
    data: [
      {
        userId,
        type: "OXYGEN_SATURATION",
        value: 94,
        unit: "%",
        source: "GARMIN",
        measuredAt: wake,
        externalId: `sleep:${day}:spo2`,
      },
      {
        userId,
        type: "HRV_RMSSD",
        value: 25,
        unit: "ms",
        source: "GARMIN",
        measuredAt: new Date(`${day}T12:00:00Z`),
        externalId: `hrv:${day}:hrv_rmssd`,
      },
    ],
  });
}

async function liveGarmin(userId: string) {
  return prisma.measurement.findMany({
    where: { userId, source: "GARMIN", deletedAt: null },
    select: {
      type: true,
      value: true,
      unit: true,
      externalId: true,
      measuredAt: true,
      deviceType: true,
    },
    orderBy: [{ type: "asc" }, { measuredAt: "asc" }, { externalId: "asc" }],
  });
}

beforeEach(async () => {
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
});

describe("Garmin readings in the dense fold", () => {
  it("folds old readings to hourly means, keeps the night's values, and a re-read writes nothing", async () => {
    const user = await makeUser({ timezone: "UTC" });
    const day = dayKeyAgo(120);
    const readings = readingsOn(day);
    expect(
      await writeGarminIntraday(user.id, all(readings), {
        emitArrivals: false,
      }),
    ).toBe(706 + 20 + 83);
    await nightSummaries(user.id, day);
    const dayBefore = await prisma.measurementRollup.findFirstOrThrow({
      where: { userId: user.id, type: "PULSE", granularity: "DAY" },
      orderBy: { count: "desc" },
    });

    const summary = await runDenseIntradayRetention(prisma, {
      userId: user.id,
      log: () => {},
    });
    expect(summary.totals.daysFailed).toBe(0);

    const live = await liveGarmin(user.id);
    // No reading is left raw; every kind folded to hourly means.
    expect(live.filter((r) => r.externalId?.startsWith("intraday:"))).toEqual(
      [],
    );
    const hourly = (type: MeasurementType) =>
      live.filter((r) => r.type === type && r.externalId?.startsWith("stats:"));
    expect(hourly("PULSE").length).toBeGreaterThan(20);
    expect(hourly("OXYGEN_SATURATION").length).toBeGreaterThan(10);
    expect(hourly("HRV_RMSSD").length).toBeGreaterThan(5);
    for (const row of hourly("HRV_RMSSD")) {
      expect(row.externalId).toMatch(
        /^stats:HKQuantityTypeIdentifierHeartRateVariabilityRMSSD:\d{4}-\d{2}-\d{2}T\d{2}$/,
      );
    }
    // The night's SpO2 and HRV values are no samples and stay as they were.
    expect(
      live
        .filter(
          (r) =>
            r.externalId?.startsWith("sleep:") ||
            r.externalId?.startsWith("hrv:"),
        )
        .map((r) => [r.type, r.value])
        .sort(),
    ).toEqual([
      ["HRV_RMSSD", 25],
      ["OXYGEN_SATURATION", 94],
    ]);
    // The DAY bucket keeps the figures of the raw readings.
    const dayAfter = await prisma.measurementRollup.findFirstOrThrow({
      where: {
        userId: user.id,
        type: "PULSE",
        granularity: "DAY",
        bucketStart: dayBefore.bucketStart,
      },
    });
    expect(dayAfter.minValue).toBe(dayBefore.minValue);
    expect(dayAfter.maxValue).toBe(dayBefore.maxValue);

    // A backfill reading the same days again inserts nothing.
    expect(
      await writeGarminIntraday(user.id, all(readings), {
        emitArrivals: false,
      }),
    ).toBe(0);
    expect(await liveGarmin(user.id)).toEqual(live);
  });

  it("drops the readings of a metric the person switched off for Garmin", async () => {
    const user = await makeUser({ timezone: "UTC" });
    await prisma.syncExclusion.create({
      data: { userId: user.id, source: "GARMIN", type: "PULSE" },
    });
    const readings = readingsOn(dayKeyAgo(5));
    expect(
      await writeGarminIntraday(user.id, all(readings), {
        emitArrivals: false,
      }),
    ).toBe(20 + 83);
    expect(
      await prisma.measurement.count({
        where: { userId: user.id, type: "PULSE" },
      }),
    ).toBe(0);
  });

  it("keeps a reading the person deleted deleted, past the tombstone purge", async () => {
    const user = await makeUser({ timezone: "UTC" });
    const readings = readingsOn(dayKeyAgo(10)).heartRate;
    await writeGarminIntraday(user.id, readings, { emitArrivals: false });
    const old = new Date(Date.now() - (TOMBSTONE_RETENTION_DAYS + 30) * DAY_MS);
    const [byPerson, housekeeping] = readings.map((r) => r.externalId);
    await prisma.measurement.updateMany({
      where: { userId: user.id, externalId: byPerson },
      data: { deletedAt: old, deletedByPersonAt: old },
    });
    await prisma.measurement.updateMany({
      where: { userId: user.id, externalId: housekeeping },
      data: { deletedAt: old },
    });

    await cleanupExpiredMeasurementTombstones(prisma, new Date());

    // The next sync over the day: the housekeeping tombstone is gone and
    // its reading comes back; the person's deletion holds its key.
    expect(
      await writeGarminIntraday(user.id, readings, { emitArrivals: false }),
    ).toBe(1);
    const kept = await prisma.measurement.findFirstOrThrow({
      where: { userId: user.id, externalId: byPerson },
    });
    expect(kept.deletedAt).not.toBeNull();
    expect(kept.deletedByPersonAt).not.toBeNull();
  });

  it("leaves readings inside the window raw", async () => {
    const user = await makeUser({ timezone: "UTC" });
    const readings = readingsOn(dayKeyAgo(10));
    await writeGarminIntraday(user.id, all(readings), { emitArrivals: false });
    await runDenseIntradayRetention(prisma, { userId: user.id, log: () => {} });
    expect(
      await prisma.measurement.count({
        where: {
          userId: user.id,
          externalId: { startsWith: "intraday:" },
          deletedAt: null,
        },
      }),
    ).toBe(706 + 20 + 83);
  });
});

describe("Garmin readings in the views", () => {
  it("shows the heart rate on the pulse chart's day", async () => {
    const user = await makeUser({ timezone: "UTC" });
    const day = dayKeyAgo(3);
    await writeGarminIntraday(user.id, readingsOn(day).heartRate, {
      emitArrivals: false,
    });
    // The recorded day runs from 05:00 UTC to 05:00 UTC the next day.
    const result = await loadIntradayPulse(user.id, "UTC", day);
    expect(result.resolution).toBe("tenMin");
    expect(result.series.length).toBeGreaterThan(100);
    const n = result.series.reduce((acc, b) => acc + b.count, 0);
    const onDay = readingsOn(day).heartRate.filter(
      (r) => r.measuredAt.toISOString().slice(0, 10) === day,
    );
    expect(n).toBe(onDay.length);
  });

  it("shows the SpO2 and HRV readings on their pages' day chart, without the nightly values", async () => {
    const user = await makeUser({ timezone: "UTC" });
    const day = dayKeyAgo(3);
    const readings = readingsOn(day);
    await writeGarminIntraday(user.id, all(readings), { emitArrivals: false });
    await nightSummaries(user.id, day);
    const visible = new Set<MeasurementType>([
      "OXYGEN_SATURATION",
      "HEART_RATE_VARIABILITY",
      "HRV_RMSSD",
    ]);
    const onDay = (rows: GarminMappedMeasurement[]) =>
      rows.filter((r) => r.measuredAt.toISOString().slice(0, 10) === day);

    const spo2 = await loadIntradayVital(
      user.id,
      "UTC",
      day,
      "spo2",
      visible,
      null,
    );
    expect(spo2).toMatchObject({
      type: "OXYGEN_SATURATION",
      source: "GARMIN",
      unit: "%",
      resolution: "tenMin",
    });
    // One bucket per hourly level; the night's 94 % average is not one.
    expect(spo2.series.reduce((n, b) => n + b.count, 0)).toBe(
      onDay(readings.spo2).length,
    );

    const hrv = await loadIntradayVital(
      user.id,
      "UTC",
      day,
      "hrv",
      visible,
      null,
    );
    expect(hrv).toMatchObject({ type: "HRV_RMSSD", unit: "ms" });
    expect(hrv.series.reduce((n, b) => n + b.count, 0)).toBe(
      onDay(readings.hrv).length,
    );
    // The night's average sits on local noon and is no reading of noon.
    expect(hrv.series.some((b) => b.startMinute === 720)).toBe(false);

    // RMSSD is the recovery module's: left out of the read when it is off.
    const withoutRecovery = await loadIntradayVital(
      user.id,
      "UTC",
      day,
      "hrv",
      new Set<MeasurementType>(["OXYGEN_SATURATION", "HEART_RATE_VARIABILITY"]),
      null,
    );
    expect(withoutRecovery).toMatchObject({ type: null, series: [] });
  });

  it("charts one source a day, the one the source order ranks first", async () => {
    const user = await makeUser({ timezone: "UTC" });
    const day = dayKeyAgo(3);
    const garmin = readingsOn(day).spo2;
    await writeGarminIntraday(user.id, garmin, { emitArrivals: false });
    // A watch writing to Apple Health the same day, at other minutes.
    await prisma.measurement.createMany({
      data: garmin.map((r, i) => ({
        userId: user.id,
        type: "OXYGEN_SATURATION" as const,
        value: 88,
        unit: "%",
        source: "APPLE_HEALTH" as const,
        measuredAt: new Date(r.measuredAt.getTime() + 25 * 60_000),
        externalId: `uuid-spo2-${i}`,
      })),
    });
    const visible = new Set<MeasurementType>(["OXYGEN_SATURATION"]);
    // The default order ranks Garmin above Apple Health for SpO2.
    const byDefault = await loadIntradayVital(
      user.id,
      "UTC",
      day,
      "spo2",
      visible,
      null,
    );
    expect(byDefault.source).toBe("GARMIN");
    expect(byDefault.series.every((b) => b.mean !== 88)).toBe(true);
    const reordered = await loadIntradayVital(
      user.id,
      "UTC",
      day,
      "spo2",
      visible,
      {
        spo2: ["APPLE_HEALTH", "GARMIN"],
      },
    );
    expect(reordered.source).toBe("APPLE_HEALTH");
    expect(reordered.series.every((b) => b.mean === 88)).toBe(true);
  });

  it("charts the HRV measure with more samples that day, never a mix", async () => {
    // RMSSD is the account's HRV (`hrv-measure.ts`), but a watch wrote more
    // SDNN samples that day: the day chart draws those and names SDNN.
    const user = await makeUser({ timezone: "UTC" });
    const day = dayKeyAgo(3);
    const night = readingsOn(day)
      .hrv.filter((r) => r.measuredAt.toISOString().slice(0, 10) === day)
      .slice(0, 2);
    await writeGarminIntraday(user.id, night, { emitArrivals: false });
    // A watch's few SDNN samples through Apple Health the same day.
    await prisma.measurement.createMany({
      data: [8, 13, 18].map((h) => ({
        userId: user.id,
        type: "HEART_RATE_VARIABILITY" as const,
        value: 41,
        unit: "ms",
        source: "APPLE_HEALTH" as const,
        measuredAt: new Date(`${day}T${String(h).padStart(2, "0")}:05:00Z`),
        externalId: `uuid-sdnn-${h}`,
      })),
    });
    const visible = new Set<MeasurementType>([
      "HEART_RATE_VARIABILITY",
      "HRV_RMSSD",
    ]);
    const hrv = await loadIntradayVital(
      user.id,
      "UTC",
      day,
      "hrv",
      visible,
      null,
    );
    expect(hrv).toMatchObject({
      type: "HEART_RATE_VARIABILITY",
      source: "APPLE_HEALTH",
    });
    expect(hrv.series.reduce((n, b) => n + b.count, 0)).toBe(3);
    // A day without RMSSD draws SDNN.
    const otherDay = dayKeyAgo(4);
    await prisma.measurement.create({
      data: {
        userId: user.id,
        type: "HEART_RATE_VARIABILITY",
        value: 44,
        unit: "ms",
        source: "APPLE_HEALTH",
        measuredAt: new Date(`${otherDay}T09:05:00Z`),
        externalId: "uuid-sdnn-other-day",
      },
    });
    const fallback = await loadIntradayVital(
      user.id,
      "UTC",
      otherDay,
      "hrv",
      visible,
      null,
    );
    expect(fallback).toMatchObject({
      type: "HEART_RATE_VARIABILITY",
      source: "APPLE_HEALTH",
    });
    // Without the recovery module the SDNN samples are what is left.
    const sdnn = await loadIntradayVital(
      user.id,
      "UTC",
      day,
      "hrv",
      new Set<MeasurementType>(["HEART_RATE_VARIABILITY"]),
      null,
    );
    expect(sdnn).toMatchObject({
      type: "HEART_RATE_VARIABILITY",
      source: "APPLE_HEALTH",
    });
    expect(sdnn.series).toHaveLength(3);
  });

  it("reads an older SpO2 day back from the hourly means", async () => {
    const user = await makeUser({ timezone: "UTC" });
    const day = dayKeyAgo(120);
    await writeGarminIntraday(user.id, readingsOn(day).spo2, {
      emitArrivals: false,
    });
    await runDenseIntradayRetention(prisma, { userId: user.id, log: () => {} });
    const spo2 = await loadIntradayVital(
      user.id,
      "UTC",
      day,
      "spo2",
      new Set<MeasurementType>(["OXYGEN_SATURATION"]),
      null,
    );
    expect(spo2.resolution).toBe("hourly");
    expect(spo2.series.length).toBeGreaterThan(10);
  });

  it("draws the night's HRV, SpO2 and pulse readings over the sleep timeline", async () => {
    const user = await makeUser({ timezone: "UTC" });
    const day = dayKeyAgo(2);
    const readings = readingsOn(day);
    await writeGarminIntraday(user.id, all(readings), { emitArrivals: false });
    await nightSummaries(user.id, day);
    const night = readingsOn(day).hrv;
    const overlays = await readNightOverlays({
      userId: user.id,
      session: {
        night: day,
        timeZone: "UTC",
        source: "GARMIN",
        start: night[0]!.measuredAt,
        end: night.at(-1)!.measuredAt,
      },
      priorityJson: null,
      visibleTypes: new Set<MeasurementType>([
        "PULSE",
        "HRV_RMSSD",
        "OXYGEN_SATURATION",
      ]),
    });
    const byKind = Object.fromEntries(overlays.metrics.map((m) => [m.kind, m]));
    expect(byKind.hrv).toMatchObject({ type: "HRV_RMSSD", source: "GARMIN" });
    expect(byKind.hrv!.points.length).toBeGreaterThan(40);
    expect(byKind.spo2).toMatchObject({
      type: "OXYGEN_SATURATION",
      source: "GARMIN",
    });
    expect(byKind.spo2!.points.length).toBeGreaterThanOrEqual(2);
    expect(byKind.pulse).toMatchObject({ type: "PULSE", source: "GARMIN" });
  });
});

describe("Garmin readings in a backup", () => {
  it("restores every reading once, and a later sync over those days writes nothing", async () => {
    const owner = await makeUser({ role: "ADMIN", timezone: "UTC" });
    const session = await prisma.session.create({
      data: { userId: owner.id, expiresAt: new Date(Date.now() + 60_000) },
    });
    cookieJar.set("healthlog_session", session.id);
    const day = dayKeyAgo(4);
    const readings = all(readingsOn(day));
    await writeGarminIntraday(owner.id, readings, { emitArrivals: false });
    await nightSummaries(owner.id, day);
    const before = await liveGarmin(owner.id);

    const { payload } = await buildFullBackupPayload(prisma, owner.id, {
      purpose: "disaster-recovery",
    });
    const parsed = parseBackupPayload(JSON.stringify(payload));
    const backup = await prisma.dataBackup.create({
      data: {
        userId: owner.id,
        type: "GARMIN_INTRADAY_ROUND_TRIP",
        data: encrypt(JSON.stringify(parsed)),
      },
    });
    await prisma.measurement.deleteMany({ where: { userId: owner.id } });

    const response = await RESTORE(
      new Request(`http://localhost/api/admin/backups/${backup.id}/restore`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: "RESTORE" }),
      }) as unknown as Parameters<typeof RESTORE>[0],
      { params: Promise.resolve({ id: backup.id }) },
    );
    expect(response.status).toBe(200);
    expect(await liveGarmin(owner.id)).toEqual(before);

    expect(
      await writeGarminIntraday(owner.id, readings, { emitArrivals: false }),
    ).toBe(0);
    expect(await liveGarmin(owner.id)).toEqual(before);
  });
});
