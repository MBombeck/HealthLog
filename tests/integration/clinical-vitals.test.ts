/**
 * Vital signs from clinical records (#2175) against a real Postgres:
 * `POST /api/labs/fhir-batch` with `recordType: "vital_sign"`.
 *
 *   - they are stored as measurements of the source CLINIC;
 *   - sending them again changes nothing, a corrected record replaces its
 *     rows, a withdrawn one takes them back, a deletion by the person holds;
 *   - every record is a row of its own: nothing another source states hides
 *     or moves it, and the day counts it last;
 *   - the home blood pressure week leaves them out.
 *
 * Every fixture is synthetic.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: vi.fn(() => null),
}));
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
      set: (name: string, value: string) => {
        cookieJar.set(name, value);
      },
      delete: (name: string) => {
        cookieJar.delete(name);
      },
    })),
  };
});

const { POST } = await import("@/app/api/labs/fhir-batch/route");
const { DELETE } = await import("@/app/api/measurements/by-external-ids/route");
const { PUT } = await import("@/app/api/measurements/[id]/route");
const { afterMeasurementMutation } =
  await import("@/lib/rollups/after-measurement-mutation");
const { invalidateUserTimezone } = await import("@/lib/tz/resolver");
const { personDeletion } = await import("@/lib/sync/tombstone-repost");

const { buildFullBackupPayload } =
  await import("@/lib/export/full-backup-payload");
const { restoreBackup } = await import("@/lib/export/restore-backup");
const { STORED_BACKUP_SELECT } = await import("@/lib/export/stored-backup");
const { encrypt } = await import("@/lib/crypto");

const prisma = getPrismaClient();
const USER = "user-clinical-vitals";
const AT = "2026-03-02T09:00:00Z";
const LOINC = "http://loinc.org";
const coded = (code: string) => ({ coding: [{ system: LOINC, code }] });

type Extra = Record<string, unknown>;

function pressure(id: string, sys: number, dia: number, extra: Extra = {}) {
  return {
    resourceType: "Observation",
    id,
    status: "final",
    category: [{ coding: [{ code: "vital-signs" }] }],
    code: coded("85354-9"),
    effectiveDateTime: AT,
    component: [
      {
        code: coded("8480-6"),
        valueQuantity: { value: sys, code: "mm[Hg]" },
      },
      {
        code: coded("8462-4"),
        valueQuantity: { value: dia, code: "mm[Hg]" },
      },
    ],
    ...extra,
  };
}

function single(id: string, code: string, quantity: Extra, extra: Extra = {}) {
  return {
    resourceType: "Observation",
    id,
    status: "final",
    code: coded(code),
    effectiveDateTime: AT,
    valueQuantity: quantity,
    ...extra,
  };
}

const pulse = (id: string, value: number, extra: Extra = {}) =>
  single(id, "8867-4", { value, code: "/min" }, extra);

interface Result {
  index: number;
  status: string;
  reason?: string;
  externalIds?: string[];
}

async function send(...resources: Array<{ id: string } & Extra>) {
  const response = await POST(
    new NextRequest("http://localhost/api/labs/fhir-batch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        records: resources.map((resource) => ({
          recordType: "vital_sign",
          resource,
          fhirVersion: "4.0.1",
          identifier: resource.id,
          sourceURL: "https://fhir.example-clinic.test/R4",
        })),
      }),
    }),
  );
  expect(response.status).toBe(200);
  const { data } = (await response.json()) as { data: { results: Result[] } };
  return data.results;
}

/** Status and reason of each result. */
async function answers(...resources: Parameters<typeof send>) {
  return (await send(...resources)).map((r) =>
    r.reason ? `${r.status}:${r.reason}` : r.status,
  );
}

/** The live readings, `SOURCE TYPE value`, sorted. */
async function live() {
  const rows = await prisma.measurement.findMany({
    where: { userId: USER, deletedAt: null },
    select: { source: true, type: true, value: true },
  });
  return rows.map((r) => `${r.source} ${r.type} ${r.value}`).sort();
}

async function store(
  source: "MANUAL" | "APPLE_HEALTH" | "WITHINGS" | "IMPORT",
  at: string,
  values: Partial<
    Record<
      "BLOOD_PRESSURE_SYS" | "BLOOD_PRESSURE_DIA" | "PULSE" | "WEIGHT",
      number
    >
  >,
) {
  const rows = Object.entries(values).map(([type, value]) => ({
    type: type as "PULSE",
    value,
    measuredAt: new Date(at),
  }));
  await prisma.measurement.createMany({
    data: rows.map((r) => ({
      ...r,
      userId: USER,
      unit: "x",
      source,
      externalId: `${source}-${r.type}-${at}`,
    })),
  });
  await afterMeasurementMutation(USER, rows, { source: "manual" });
}

/** The one stored row of `source`. */
const only = (source: "MANUAL" | "APPLE_HEALTH" | "CLINIC") =>
  prisma.measurement.findFirstOrThrow({ where: { userId: USER, source } });

/** The person edits a reading. */
async function edit(id: string, body: Extra) {
  const response = await PUT(
    new NextRequest(`http://localhost/api/measurements/${id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );
  expect(response.status).toBe(200);
}

/** The phone reports samples or records as gone; answers how many went. */
async function remove(body: Extra) {
  const response = await DELETE(
    new NextRequest("http://localhost/api/measurements/by-external-ids", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return ((await response.json()) as { data: { deletedCount: number } }).data
    .deletedCount;
}

const CLINIC_120 = [
  "CLINIC BLOOD_PRESSURE_DIA 80",
  "CLINIC BLOOD_PRESSURE_SYS 120",
];
const MANUAL_120 = [
  "MANUAL BLOOD_PRESSURE_DIA 80",
  "MANUAL BLOOD_PRESSURE_SYS 120",
];

beforeEach(async () => {
  await truncateAllTables(prisma);
  invalidateUserTimezone(USER);
  cookieJar.clear();
  headerJar.clear();
  await prisma.user.create({
    data: {
      id: USER,
      username: "clinical-vitals",
      email: "clinical-vitals@example.test",
      timezone: "Europe/Berlin",
    },
  });
  const session = await prisma.session.create({
    data: { userId: USER, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
});

describe("vital signs from clinical records", () => {
  it("stores them as the clinic's and reports what it cannot place", async () => {
    const results = await send(
      pressure("bp", 120, 80),
      single("w", "29463-7", { value: 160, unit: "lb" }),
      single("t", "8310-5", { value: 98.6, unit: "degF" }),
      single("h", "8302-2", { value: 175, unit: "cm" }),
      single("bmi", "39156-5", { value: 24, unit: "kg/m2" }),
      single("x", "8287-5", { value: 55, unit: "cm" }),
    );
    expect(results.map((r) => r.reason ?? r.status)).toEqual([
      "inserted",
      "inserted",
      "inserted",
      "inserted",
      "computed_value",
      "unsupported_vital",
    ]);
    expect(results[0]!.externalIds).toHaveLength(2);
    expect(await live()).toEqual([
      ...CLINIC_120,
      "CLINIC BODY_TEMPERATURE 37",
      "CLINIC WEIGHT 72.57",
    ]);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: USER } });
    expect(user.heightCm).toBe(175);
  });

  it("changes nothing when the same records come again", async () => {
    const records = [
      pressure("bp", 120, 80),
      single("p", "8867-4", { value: 70, code: "/min" }),
      single(
        "day",
        "8867-4",
        { value: 71, code: "/min" },
        {
          effectiveDateTime: "2026-03-04",
        },
      ),
    ];
    const first = await send(...records);
    const before = await prisma.measurement.findMany({
      orderBy: { id: "asc" },
    });
    const again = await send(...records);
    expect(again.map((r) => r.status)).toEqual([
      "duplicate",
      "duplicate",
      "duplicate",
    ]);
    expect(again.map((r) => r.externalIds)).toEqual(
      first.map((r) => r.externalIds),
    );
    expect(
      await prisma.measurement.findMany({ orderBy: { id: "asc" } }),
    ).toEqual(before);
  });

  it("replaces the rows of a corrected record and ignores an older version", async () => {
    const version = (hour: string) => ({
      meta: { lastUpdated: `2026-03-02T${hour}:00:00Z` },
    });
    const original = pressure("bp", 210, 80, version("10"));
    await send(original);
    await prisma.measurement.updateMany({
      where: { userId: USER, type: "BLOOD_PRESSURE_SYS" },
      data: { notes: "kept" },
    });
    expect(
      await answers(
        pressure("bp", 120, 80, { status: "amended", ...version("12") }),
      ),
    ).toEqual(["updated"]);
    expect(await live()).toEqual(CLINIC_120);
    expect(await answers(original)).toEqual(["duplicate"]);
    expect(await live()).toEqual(CLINIC_120);
    const sys = await prisma.measurement.findFirstOrThrow({
      where: { userId: USER, type: "BLOOD_PRESSURE_SYS" },
    });
    expect(sys).toMatchObject({ notes: "kept" });
    expect(sys.syncVersion).toBeGreaterThan(1);
  });

  it("takes a withdrawn record back, and never writes one it did not hold", async () => {
    const gone = pressure("bp", 120, 80, {
      status: "entered-in-error",
      meta: { lastUpdated: "2026-03-03T10:00:00Z" },
    });
    expect(await answers(gone)).toEqual(["skipped:withdrawn"]);
    const original = pressure("bp", 120, 80, {
      meta: { lastUpdated: "2026-03-02T10:00:00Z" },
    });
    await send(original);
    expect(await answers(gone)).toEqual(["removed"]);
    expect(await live()).toEqual([]);
    expect(await answers(original)).toEqual(["duplicate"]);
    expect(await live()).toEqual([]);
  });

  it("follows the versions within one batch, whatever their order", async () => {
    // The older one is written first, so both count and the newer one stands.
    expect(
      await answers(
        pressure("bp", 120, 80, { issued: "2026-03-02T12:00:00Z" }),
        pressure("bp", 210, 80, { issued: "2026-03-02T10:00:00Z" }),
      ),
    ).toEqual(["updated", "inserted"]);
    expect(await live()).toEqual(CLINIC_120);
  });

  it("refuses a version that states one half of a stored pair", async () => {
    await send(pressure("bp", 120, 80));
    expect(
      await answers(single("bp", "8480-6", { value: 130, code: "mm[Hg]" })),
    ).toEqual(["skipped:no_value"]);
    expect(await live()).toEqual(CLINIC_120);
  });

  it("follows a record that turns out to be of another kind", async () => {
    await send(pulse("p", 72));
    expect(
      await answers(single("p", "40443-4", { value: 72, code: "/min" })),
    ).toEqual(["updated"]);
    expect(await live()).toEqual(["CLINIC RESTING_HEART_RATE 72"]);
  });

  it("takes a withdrawn record that is valid again, at its new time", async () => {
    const version = (day: string) => ({
      meta: { lastUpdated: `2026-03-${day}T10:00:00Z` },
    });
    await send(pulse("p", 72, version("02")));
    await send(
      pulse("p", 72, { status: "entered-in-error", ...version("03") }),
    );
    const again = pulse("p", 72, {
      ...version("04"),
      effectiveDateTime: "2026-03-01T08:00:00Z",
    });
    expect(await answers(again)).toEqual(["inserted"]);
    expect((await only("CLINIC")).measuredAt.toISOString()).toBe(
      "2026-03-01T08:00:00.000Z",
    );
  });

  it("keeps a reading the person deleted away, a correction of it too", async () => {
    await send(pressure("bp", 120, 80));
    await prisma.measurement.updateMany({
      where: { userId: USER },
      data: personDeletion(),
    });
    expect(
      await answers(pressure("bp", 120, 80), pressure("bp", 125, 80)),
    ).toEqual(["skipped:deleted_in_healthlog", "skipped:deleted_in_healthlog"]);
    expect(await live()).toEqual([]);
  });

  it("deletes by the ids it answered, only when asked for the clinic's", async () => {
    const [result] = await send(pressure("bp", 120, 80));
    const externalIds = result!.externalIds!;
    expect(await remove({ externalIds })).toBe(0);
    expect(await live()).toEqual(CLINIC_120);
    expect(await remove({ externalIds, source: "CLINIC" })).toBe(2);
    expect(await live()).toEqual([]);
    // Back in Apple Health, so back here.
    expect(await answers(pressure("bp", 120, 80))).toEqual(["inserted"]);
    expect(await live()).toEqual(CLINIC_120);
  });

  it("keeps several readings a clinic wrote under one minute", async () => {
    await send(pressure("a", 120, 80), pressure("b", 124, 82));
    expect(await live()).toHaveLength(4);
    expect(
      await answers(pressure("b", 124, 82), pressure("a", 120, 80)),
    ).toEqual(["duplicate", "duplicate"]);
    // Another record is a reading of its own, whatever it states.
    expect(await answers(pressure("c", 120, 80))).toEqual(["inserted"]);
    expect(await live()).toHaveLength(6);
  });
});

describe("a reading another source states too", () => {
  const typed = { BLOOD_PRESSURE_SYS: 120, BLOOD_PRESSURE_DIA: 80 };
  const BOTH = [...CLINIC_120, ...MANUAL_120];

  it.each(["before", "after"])(
    "stands beside the clinic's when it was typed in %s it",
    async (order) => {
      if (order === "before") {
        await store("MANUAL", "2026-03-02T18:30:00Z", typed);
      }
      expect(await answers(pressure("bp", 120, 80))).toEqual(["inserted"]);
      if (order === "after") await store("MANUAL", AT, typed);
      expect(await live()).toEqual(BOTH);
      expect(await answers(pressure("bp", 120, 80))).toEqual(["duplicate"]);
      expect(await live()).toEqual(BOTH);
    },
  );

  it("changes nothing on the clinic's when it is corrected or deleted", async () => {
    await send(pulse("p", 72));
    await store("MANUAL", "2026-03-02T18:00:00Z", { PULSE: 72 });
    await edit((await only("MANUAL")).id, { value: 75 });
    expect(await live()).toEqual(["CLINIC PULSE 72", "MANUAL PULSE 75"]);
    await prisma.measurement.updateMany({
      where: { userId: USER, source: "MANUAL" },
      data: personDeletion(),
    });
    expect(await answers(pulse("p", 72), pulse("q", 75))).toEqual([
      "duplicate",
      "inserted",
    ]);
    expect(await live()).toEqual(["CLINIC PULSE 72", "CLINIC PULSE 75"]);
  });

  it("changes nothing on the clinic's when it goes at its source", async () => {
    await store("APPLE_HEALTH", "2026-03-02T09:00:20Z", { PULSE: 72 });
    await send(pulse("p", 72));
    expect(await live()).toEqual(["APPLE_HEALTH PULSE 72", "CLINIC PULSE 72"]);
    const { externalId } = await only("APPLE_HEALTH");
    expect(await remove({ externalIds: [externalId] })).toBe(1);
    expect(await live()).toEqual(["CLINIC PULSE 72"]);
  });

  it("shares halves with the clinic's: every pressure stays whole", async () => {
    await store("MANUAL", "2026-03-02T07:00:00Z", {
      BLOOD_PRESSURE_SYS: 120,
      BLOOD_PRESSURE_DIA: 85,
    });
    expect(
      await answers(pressure("a", 120, 80), pressure("b", 130, 85)),
    ).toEqual(["inserted", "inserted"]);
    const rows = await prisma.measurement.findMany({
      where: { userId: USER, source: "CLINIC", deletedAt: null },
      orderBy: [{ measuredAt: "asc" }, { type: "asc" }],
    });
    // The two halves of a record share an instant of their own.
    const pairs = Object.values(
      Object.groupBy(rows, (r) => r.measuredAt.toISOString()),
    ).map((pair) => pair!.map((r) => r.value).sort((x, y) => y - x));
    expect(pairs).toEqual([
      [120, 80],
      [130, 85],
    ]);
  });
});

describe("what the person did to a clinic reading", () => {
  const VERSION = { meta: { lastUpdated: "2026-03-02T10:00:00Z" } };

  it("keeps its note beside a typed twin when the record comes again", async () => {
    await send(pulse("p", 72));
    await edit((await only("CLINIC")).id, { notes: "at the clinic" });
    await store("MANUAL", "2026-03-02T18:00:00Z", { PULSE: 72 });
    const before = await only("CLINIC");
    expect(await answers(pulse("p", 72))).toEqual(["duplicate"]);
    expect(await only("CLINIC")).toEqual(before);
    expect((await only("MANUAL")).notesEncrypted).toBeNull();
  });

  it.each([
    ["with a version", VERSION],
    ["without a version", {}],
  ])(
    "keeps the time they corrected when the record comes again %s",
    async (_name, version) => {
      await send(pulse("p", 72, version));
      const { id } = await only("CLINIC");
      await edit(id, { measuredAt: "2026-03-01T09:00:00.000Z" });
      expect(await answers(pulse("p", 72, version))).toEqual(["duplicate"]);
      const time = async () => (await only("CLINIC")).measuredAt.toISOString();
      expect(await time()).toBe("2026-03-01T09:00:00.000Z");
      // A correction leaves it as well, whether or not it names another time.
      const corrected = (value: number, day: string, at: string) =>
        pulse("p", value, {
          meta: { lastUpdated: `2026-03-${day}T10:00:00Z` },
          effectiveDateTime: at,
        });
      expect(
        await answers(
          corrected(74, "04", AT),
          corrected(75, "05", "2026-03-02T11:00:00Z"),
        ),
      ).toEqual(["updated", "updated"]);
      expect(await live()).toEqual(["CLINIC PULSE 75"]);
      expect(await time()).toBe("2026-03-01T09:00:00.000Z");
    },
  );

  it("moves with the clinic's correction when they did not", async () => {
    await send(pressure("bp", 120, 80, VERSION));
    const later = pressure("bp", 120, 80, {
      meta: { lastUpdated: "2026-03-04T10:00:00Z" },
      effectiveDateTime: "2026-03-01T08:00:00Z",
    });
    expect(await answers(later)).toEqual(["updated"]);
    const rows = await prisma.measurement.findMany({ where: { userId: USER } });
    expect(rows.map((r) => r.measuredAt.toISOString())).toEqual(
      Array(2).fill("2026-03-01T08:00:00.000Z"),
    );
  });

  it("keeps a corrected pair on one instant beside another of that minute", async () => {
    await send(pressure("a", 120, 80), pressure("b", 130, 85));
    await edit(
      (
        await prisma.measurement.findFirstOrThrow({
          where: { userId: USER, value: 130 },
        })
      ).id,
      { notes: "standing" },
    );
    expect(await answers(pressure("b", 131, 85))).toEqual(["updated"]);
    const rows = await prisma.measurement.findMany({
      where: { userId: USER, value: { in: [131, 85] } },
    });
    expect(new Set(rows.map((r) => r.measuredAt.getTime())).size).toBe(1);
    const sys = rows.find((r) => r.value === 131)!;
    expect(sys.notesEncrypted).not.toBeNull();
  });
});

describe("when a clinic reading was taken", () => {
  it("does not take a reading at noon in UTC for a bare day", async () => {
    const noon = pulse("p", 72, {
      effectiveDateTime: "2026-03-02T13:00:00+01:00",
    });
    const day = pulse("d", 72, { effectiveDateTime: "2026-03-02" });
    expect(await answers(noon, day)).toEqual(["inserted", "inserted"]);
    expect(await answers(noon, day)).toEqual(["duplicate", "duplicate"]);
    expect(await live()).toEqual(["CLINIC PULSE 72", "CLINIC PULSE 72"]);
  });

  it("keeps the day a record names in a zone beyond UTC+12", async () => {
    const { userDayKey } = await import("@/lib/tz/format");
    const timezone = "Pacific/Auckland";
    await prisma.user.update({ where: { id: USER }, data: { timezone } });
    invalidateUserTimezone(USER);
    await send(pulse("p", 72, { effectiveDateTime: "2026-01-10" }));
    const { measuredAt } = await only("CLINIC");
    expect(userDayKey(measuredAt, timezone)).toBe("2026-01-10");
  });

  it("does not store an unusable date under the issue date", async () => {
    const issued = "2026-03-02T09:00:00Z";
    expect(
      await answers(
        pulse("p", 72, { effectiveDateTime: "2019", issued }),
        pulse("q", 73, { effectiveDateTime: "2019-02-30", issued }),
        pulse("r", 74, { effectiveDateTime: undefined, issued }),
      ),
    ).toEqual([
      "skipped:invalid_date",
      "skipped:invalid_date",
      "skipped:no_date",
    ]);
    expect(await live()).toEqual([]);
  });
});

describe("what a clinic reading counts for", () => {
  it("is no part of a home blood pressure week", async () => {
    const { readBpHomeWeek } = await import("@/lib/bp-home-week/read");
    await send(pressure("bp", 150, 95));
    await store("MANUAL", "2026-03-02T07:00:00Z", {
      BLOOD_PRESSURE_SYS: 120,
      BLOOD_PRESSURE_DIA: 80,
    });
    const week = await prisma.bpHomeWeek.create({
      data: {
        userId: USER,
        startDay: new Date("2026-03-01T00:00:00Z"),
        timeZone: "Europe/Berlin",
        morningHour: 7,
        eveningHour: 20,
        reminders: false,
      },
    });
    const view = await readBpHomeWeek(week, new Date("2026-03-04T12:00:00Z"));
    const read = JSON.stringify(view);
    expect(read).toContain("120");
    expect(read).not.toContain("150");
  });

  it.each(["MANUAL", "IMPORT"] as const)(
    "stands for a day only without a reading of the person's own (%s)",
    async (own) => {
      const { readRollupBuckets } =
        await import("@/lib/rollups/measurement-rollup-reads");
      await send(
        pressure("a", 150, 95),
        pressure("b", 140, 90, { effectiveDateTime: "2026-03-05T09:00:00Z" }),
      );
      await store(own, "2026-03-02T07:00:00Z", {
        BLOOD_PRESSURE_SYS: 120,
        BLOOD_PRESSURE_DIA: 80,
      });
      const days = await readRollupBuckets(
        USER,
        "BLOOD_PRESSURE_SYS",
        "DAY",
        new Date("2026-03-01T00:00:00Z"),
        new Date("2026-03-07T00:00:00Z"),
        null,
      );
      expect(days.map((d) => d.mean)).toEqual([120, 140]);
    },
  );
});

describe("where a clinic reading goes", () => {
  const read = async (
    get: (request: NextRequest) => Promise<Response>,
    path: string,
  ) => (await get(new NextRequest(`http://localhost${path}`))).text();

  it("names its source in the list, the sync feed and the CSV", async () => {
    await send(pressure("bp", 120, 80));
    const list = await import("@/app/api/measurements/route");
    const feed = await import("@/app/api/sync/changes/route");
    const csv = await import("@/app/api/export/measurements/route");
    for (const body of [
      await read(list.GET, "/api/measurements?sourceEq=CLINIC"),
      await read(feed.GET, "/api/sync/changes"),
      await read(csv.GET, "/api/export/measurements?format=csv"),
    ]) {
      expect(body).toContain("BLOOD_PRESSURE_SYS");
      expect(body).toContain("CLINIC");
    }
  });

  it("survives a backup, and the same record sent again adds nothing", async () => {
    const records = [
      pressure("bp", 120, 80),
      single("p", "8867-4", { value: 70, code: "/min" }),
    ];
    await send(...records);
    await prisma.measurement.updateMany({
      where: { userId: USER, type: "PULSE" },
      data: personDeletion(),
    });
    const { payload } = await buildFullBackupPayload(prisma, USER, {
      purpose: "disaster-recovery",
    });
    await prisma.measurement.deleteMany({ where: { userId: USER } });
    const { id } = await prisma.dataBackup.create({
      data: {
        userId: USER,
        type: "CLINIC_ROUND_TRIP",
        data: encrypt(JSON.stringify(payload)),
      },
    });
    await restoreBackup({
      backup: await prisma.dataBackup.findUniqueOrThrow({
        where: { id },
        select: STORED_BACKUP_SELECT,
      }),
      actorUserId: USER,
      ipAddress: null,
      restoreInstanceSettings: false,
    });
    expect(await live()).toEqual(CLINIC_120);
    expect(await answers(...records)).toEqual([
      "duplicate",
      "skipped:deleted_in_healthlog",
    ]);
    expect(await live()).toEqual(CLINIC_120);
  });
});
