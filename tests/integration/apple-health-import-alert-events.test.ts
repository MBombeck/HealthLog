/**
 * Heart alerts of an Apple Health export, against real Postgres: they are
 * stored as the iPhone app's sync stores them, an alert both deliver is one
 * row in either order, importing twice adds nothing, and a type HealthLog
 * does not map stays reported. A walking steadiness warning stored under the
 * wrong severity takes the one its sample states when it arrives again.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { streamParseExportXml } from "@/lib/measurements/import-apple-health-export";

import { cookieJar, headerJar } from "./mock-next-headers";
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

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
});

async function signIn(): Promise<string> {
  const prisma = getPrismaClient();
  const owner = await prisma.user.create({
    data: {
      username: "alert-owner",
      email: "alert-owner@example.test",
      timezone: "Europe/Berlin",
    },
  });
  const session = await prisma.session.create({
    data: { userId: owner.id, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
  return owner.id;
}

const HK = "HKCategoryTypeIdentifier";
const EXPORT = `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="en_US">
  <Record type="${HK}HighHeartRateEvent" sourceName="Watch" sourceVersion="11.0"
          startDate="2026-05-14 08:00:00 +0200" endDate="2026-05-14 08:10:00 +0200"
          value="HKCategoryValueNotApplicable">
    <MetadataEntry key="HKHeartRateEventThreshold" value="120 count/min"/>
  </Record>
  <Record type="${HK}LowHeartRateEvent" sourceName="Watch" sourceVersion="11.0"
          startDate="2026-05-15 03:00:00 +0200" endDate="2026-05-15 03:10:00 +0200"/>
  <Record type="${HK}IrregularHeartRhythmEvent" sourceName="Watch" sourceVersion="11.0"
          startDate="2026-05-16 03:00:00 +0200" endDate="2026-05-16 05:00:00 +0200"
          value="HKCategoryValueNotApplicable"/>
  <Record type="${HK}AddedLaterEvent" sourceName="Watch" sourceVersion="11.0"
          startDate="2026-05-16 03:00:00 +0200" endDate="2026-05-16 05:00:00 +0200"
          value="HKCategoryValueNotApplicable"/>
</HealthData>`;

async function importExport(userId: string, xml = EXPORT) {
  const dir = mkdtempSync(join(tmpdir(), "healthlog-alert-events-"));
  try {
    const xmlPath = join(dir, "export.xml");
    writeFileSync(xmlPath, xml);
    return await streamParseExportXml({
      xmlPath,
      userId,
      userTimezone: "Europe/Berlin",
      prisma: getPrismaClient(),
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The same three alerts as the iPhone app sends them. */
async function sync(): Promise<string[]> {
  const { POST } = await import("@/app/api/measurements/batch/route");
  const sample = (n: number, type: string, start: string, end: string) => ({
    hkIdentifier: `${HK}${type}`,
    value: 1,
    unit: "event",
    categoryValue: 0,
    startDate: start,
    endDate: end,
    externalId: `6F1C2D3E-0000-4000-8000-00000000B00${n}`,
    externalSourceVersion: "Watch7,1",
    deviceType: "watch",
  });
  const response = await POST(
    new NextRequest("http://localhost/api/measurements/batch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        entries: [
          sample(
            1,
            "HighHeartRateEvent",
            "2026-05-14T06:00:00Z",
            "2026-05-14T06:10:00Z",
          ),
          sample(
            2,
            "LowHeartRateEvent",
            "2026-05-15T01:00:00Z",
            "2026-05-15T01:10:00Z",
          ),
          sample(
            3,
            "IrregularHeartRhythmEvent",
            "2026-05-16T01:00:00Z",
            "2026-05-16T03:00:00Z",
          ),
        ],
      }),
    }),
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    data: { entries: Array<{ status: string }> };
  };
  return body.data.entries.map((entry) => entry.status);
}

/** Every stored row, deleted ones included. */
function stored(userId: string) {
  return getPrismaClient().measurement.findMany({
    where: { userId },
    orderBy: { measuredAt: "asc" },
    select: {
      type: true,
      value: true,
      unit: true,
      source: true,
      measuredAt: true,
      rhythmClassification: true,
      deletedAt: true,
    },
  });
}

const row = (type: string, at: string, rhythmClassification: string) => ({
  type,
  value: 1,
  unit: "event",
  source: "APPLE_HEALTH",
  measuredAt: new Date(at),
  rhythmClassification,
  deletedAt: null,
});
const ALERTS = [
  row("HIGH_HEART_RATE_EVENT", "2026-05-14T06:10:00Z", "FIRED"),
  row("LOW_HEART_RATE_EVENT", "2026-05-15T01:10:00Z", "FIRED"),
  row("IRREGULAR_RHYTHM_NOTIFICATION", "2026-05-16T03:00:00Z", "IRREGULAR"),
];

describe("heart alerts of an Apple Health export", () => {
  it("stores them, and importing again adds nothing", async () => {
    const userId = await signIn();
    const first = await importExport(userId);
    expect(await stored(userId)).toEqual(ALERTS);
    // Only the type without a mapping is reported as left out.
    expect(first.unknown).toEqual({ [`${HK}AddedLaterEvent`]: 1 });

    const second = await importExport(userId);
    expect(await stored(userId)).toEqual(ALERTS);
    expect(second.perType.HIGH_HEART_RATE_EVENT).toMatchObject({
      inserted: 0,
      updated: 1,
    });
  });

  it("keeps one row for an alert the phone sent before the import", async () => {
    const userId = await signIn();
    expect(await sync()).toEqual(["inserted", "inserted", "inserted"]);
    expect(await stored(userId)).toEqual(ALERTS);
    await importExport(userId);
    expect(await stored(userId)).toEqual(ALERTS);
    // The row at the same instant takes the phone's own sample id again.
    expect(await sync()).toEqual(["updated", "updated", "updated"]);
    expect(await stored(userId)).toEqual(ALERTS);
  });

  it("keeps one row for an alert the phone sends after the import", async () => {
    const userId = await signIn();
    await importExport(userId);
    expect(await sync()).toEqual(["updated", "updated", "updated"]);
    expect(await stored(userId)).toEqual(ALERTS);
  });
});

describe("loud environment alerts of an Apple Health export", () => {
  it("are read under the name HealthKit writes, as the phone's row", async () => {
    const userId = await signIn();
    // The string behind `...EnvironmentalAudioExposureEvent` in HealthKit.
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="en_US">
  <Record type="${HK}AudioExposureEvent" sourceName="Watch"
          startDate="2026-05-14 08:00:00 +0200" endDate="2026-05-14 08:03:00 +0200"
          value="HKCategoryValueEnvironmentalAudioExposureEventMomentaryLimit"/>
</HealthData>`;
    const alert = {
      type: "AUDIO_EXPOSURE_EVENT",
      value: 1,
      unit: "count",
      source: "APPLE_HEALTH",
      measuredAt: new Date("2026-05-14T06:03:00Z"),
      rhythmClassification: null,
      deletedAt: null,
    };
    const result = await importExport(userId, xml);
    expect(result.unknown).toEqual({});
    expect(await stored(userId)).toEqual([alert]);

    const { POST } = await import("@/app/api/measurements/batch/route");
    const response = await POST(
      new NextRequest("http://localhost/api/measurements/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          entries: [
            {
              hkIdentifier: `${HK}EnvironmentalAudioExposureEvent`,
              value: 1,
              unit: "event",
              categoryValue: 1,
              startDate: "2026-05-14T06:00:00Z",
              endDate: "2026-05-14T06:03:00Z",
              externalId: "6F1C2D3E-0000-4000-8000-00000000D001",
            },
          ],
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(await stored(userId)).toEqual([alert]);
    await importExport(userId, xml);
    expect(await stored(userId)).toEqual([alert]);
  });
});

describe("the severity of a stored walking steadiness warning", () => {
  const STEADINESS = "HKCategoryValueAppleWalkingSteadinessEvent";
  const SAMPLE_ID = "6F1C2D3E-0000-4000-8000-00000000C001";
  const AT = new Date("2026-05-14T06:00:00Z");
  const warning = (value?: string) => `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="en_US">
  <Record type="${HK}AppleWalkingSteadinessEvent" sourceName="iPhone"
          startDate="2026-05-14 08:00:00 +0200" endDate="2026-05-14 08:00:00 +0200"
          ${value ? `value="${STEADINESS}${value}"` : ""}/>
</HealthData>`;

  async function resend(categoryValue?: number): Promise<string> {
    const { POST } = await import("@/app/api/measurements/batch/route");
    const response = await POST(
      new NextRequest("http://localhost/api/measurements/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          entries: [
            {
              hkIdentifier: `${HK}AppleWalkingSteadinessEvent`,
              value: 1,
              unit: "event",
              categoryValue,
              startDate: AT.toISOString(),
              endDate: AT.toISOString(),
              externalId: SAMPLE_ID,
            },
          ],
        }),
      }),
    );
    const body = (await response.json()) as {
      data: { entries: Array<{ status: string }> };
    };
    return body.data.entries[0]!.status;
  }

  const rows = (userId: string) =>
    getPrismaClient().measurement.findMany({ where: { userId } });

  /** As the swapped table stored it. */
  async function misread(userId: string, verdict: "LOW" | "VERY_LOW") {
    await getPrismaClient().measurement.updateMany({
      where: { userId },
      data: { rhythmClassification: verdict },
    });
  }

  it.each([
    [2, "InitialVeryLow", "LOW", "VERY_LOW"],
    [3, "RepeatLow", "VERY_LOW", "LOW"],
  ] as const)(
    "is corrected for code %i when the phone or an export brings it again",
    async (code, name, wrong, right) => {
      const userId = await signIn();
      expect(await resend(code)).toBe("inserted");
      await misread(userId, wrong);
      const [before] = await rows(userId);

      expect(await resend(code)).toBe("duplicate");
      const [resent, ...others] = await rows(userId);
      expect(others).toEqual([]);
      expect(resent?.rhythmClassification).toBe(right);
      // The phone's delta read has to see the change.
      expect(resent!.syncVersion).toBe(before!.syncVersion + 1);
      // Sent once more, there is nothing left to correct.
      await resend(code);
      expect((await rows(userId))[0]!.syncVersion).toBe(resent!.syncVersion);

      // A row under the phone's id, then the same row under the export's.
      for (let run = 0; run < 2; run += 1) {
        await misread(userId, wrong);
        await importExport(userId, warning(name));
        const imported = await rows(userId);
        expect(imported).toHaveLength(1);
        expect(imported[0]!.rhythmClassification).toBe(right);
      }
    },
  );

  it("is kept when the sample names none", async () => {
    const userId = await signIn();
    await resend(2);
    expect(await resend()).toBe("duplicate");
    expect((await rows(userId))[0]!.rhythmClassification).toBe("VERY_LOW");
    await importExport(userId, warning());
    const kept = await rows(userId);
    expect(kept).toHaveLength(1);
    expect(kept[0]!.rhythmClassification).toBe("VERY_LOW");
  });

  it("leaves a deleted warning as it was", async () => {
    const userId = await signIn();
    const prisma = getPrismaClient();
    await resend(2);
    const deletedAt = new Date();
    await misread(userId, "LOW");
    await prisma.measurement.updateMany({
      where: { userId },
      data: { deletedAt, deletedByPersonAt: deletedAt },
    });
    await resend(2);
    const [gone] = await rows(userId);
    expect(gone?.deletedAt).toEqual(deletedAt);
    expect(gone?.rhythmClassification).toBe("LOW");
  });
});
