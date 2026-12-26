/**
 * What an assistant is told over MCP is what the record says, against real
 * Postgres: the day a mood is filed under, the marker a lab answer belongs to,
 * the day a visit and its links carry, and a recorded pregnancy.
 *
 * The zones sit on both sides of UTC on purpose. A rule that reads every
 * moment as the person's own day moves a plain date west of UTC, one that
 * reads every moment as a UTC day moves an appointment east of it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.APP_URL ??= "http://localhost";
process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import { pregnancyWriteData } from "@/lib/cycle/pregnancy-store";
import { linkTargets } from "@/lib/links";
import type { McpAuthContext } from "@/lib/mcp/auth";
import type { RecordLink } from "@/lib/mcp/record-links";
import { MCP_TOOLS } from "@/lib/mcp/tools";
import { MCP_WRITE_TOOLS } from "@/lib/mcp/write-tools";
import { readCanonicalRollupBuckets } from "@/lib/rollups/measurement-read";
import { readCanonicalDays } from "@/lib/rollups/measurement-rollup-reads";
import { recomputeUserRollups } from "@/lib/rollups/measurement-rollups";

import { getPrismaClient, truncateAllTables } from "./setup";

const db = () => getPrismaClient();

const ctx = (userId: string): McpAuthContext => ({
  userId,
  tokenId: "t",
  scopes: ["health:read", "health:write"],
  binding: `${userId}:t`,
  canRead: true,
  canWrite: true,
});

async function call<T>(
  userId: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const def = [...MCP_TOOLS, ...MCP_WRITE_TOOLS].find((t) => t.name === name);
  if (!def) throw new Error(`tool ${name} not registered`);
  return (await def.run(ctx(userId), args)) as T;
}

type Fetched = {
  title: string;
  text: string;
  metadata: Record<string, unknown> & { links?: RecordLink[] };
};
const fetchId = (userId: string, id: string) =>
  call<Fetched>(userId, "fetch", { id });

let counter = 0;
async function makeUser(timezone: string, extra: Record<string, unknown> = {}) {
  counter += 1;
  return db().user.create({
    data: {
      username: `mcp-answers-${counter}`,
      email: `mcp-answers-${counter}@example.test`,
      timezone,
      ...extra,
    },
  });
}

beforeEach(async () => {
  await truncateAllTables(db());
});
afterEach(() => vi.useRealTimers());

describe("log_mood", () => {
  it("files the entry under the account's day and zone", async () => {
    const user = await makeUser("America/New_York");
    vi.useFakeTimers({
      now: new Date("2026-06-28T01:00:00Z"),
      toFake: ["Date"],
    });
    const answer = await call<{ written: boolean; record: { date: string } }>(
      user.id,
      "log_mood",
      { score: 4, idempotencyKey: "mood-evening", confirm: true },
    );
    expect(answer.written).toBe(true);
    expect(answer.record.date).toBe("2026-06-27");
    expect(
      await db().moodEntry.findFirstOrThrow({ where: { userId: user.id } }),
    ).toMatchObject({ date: "2026-06-27", tz: "America/New_York" });
  });
});

describe("a lab answer is one marker's", () => {
  async function seedLipids(userId: string) {
    const takenAt = new Date("2026-05-04T07:00:00Z");
    const ids: Record<string, string> = {};
    for (const [name, value, upper] of [
      ["Cholesterin", 180, 200],
      ["HDL-Cholesterin", 55, null],
      ["LDL-Cholesterin", 170, 116],
    ] as const) {
      const marker = await db().biomarker.create({
        data: { userId, name, unit: "mg/dL", upperBound: upper },
      });
      const result = await db().labResult.create({
        data: {
          userId,
          analyte: name,
          value,
          unit: "mg/dL",
          takenAt,
          biomarkerId: marker.id,
        },
      });
      ids[name] = result.id;
    }
    return ids;
  }

  it("keeps total, HDL and LDL cholesterol apart", async () => {
    const user = await makeUser("Europe/Berlin");
    const ids = await seedLipids(user.id);

    // LDL is out of range and shares the day, which leads every other list.
    const total = await fetchId(user.id, "lab:Cholesterin");
    expect(total.title).toBe("Cholesterin");
    expect(total.text).toContain("Cholesterin: 180 mg/dL (in-range)");
    expect(total.metadata.readingId).toBe(`labresult:${ids.Cholesterin}`);

    const history = await call<{
      present: boolean;
      readings: Array<{ id: string }>;
    }>(user.id, "get_labs", { analyte: "Cholesterin", history: true });
    expect(history.readings.map((r) => r.id)).toEqual([
      `labresult:${ids.Cholesterin}`,
    ]);

    // A part of several names is nobody's history and nobody's value.
    expect(
      await call(user.id, "get_labs", { analyte: "cholesteri", history: true }),
    ).toEqual({ present: false, reason: "ambiguous_analyte" });
    const vague = await fetchId(user.id, "lab:cholesteri");
    expect(vague.metadata).toMatchObject({
      present: false,
      reason: "ambiguous_analyte",
    });
    expect(vague.text).toContain("LDL-Cholesterin");
    expect(vague.text).not.toMatch(/\b1[78]0\b/);

    // A part of one name still finds its marker, named as itself.
    const part = await fetchId(user.id, "lab:HDL-Chol");
    expect(part.title).toBe("HDL-Cholesterin");
    expect(part.metadata.analyte).toBe("HDL-Cholesterin");
  });

  it("opens a report dated today before noon UTC", async () => {
    const user = await makeUser("Europe/Berlin");
    vi.useFakeTimers({
      now: new Date("2026-06-28T06:00:00Z"),
      toFake: ["Date"],
    });
    for (const [day, value] of [
      ["2026-01-10", 1.5],
      ["2026-06-28", 2.5],
    ] as const) {
      await db().labResult.create({
        data: {
          userId: user.id,
          analyte: "TSH",
          value,
          unit: "mU/L",
          takenAt: new Date(`${day}T12:00:00Z`),
        },
      });
    }
    expect((await fetchId(user.id, "lab:TSH")).text).toContain(
      "TSH: 2.5 mU/L, measured 2026-06-28",
    );
    const { data } = await call<{ data: { recent: Array<{ value: number }> } }>(
      user.id,
      "get_labs",
    );
    expect(data.recent.map((r) => r.value)).toEqual([2.5]);
  });

  it("does not answer for a marker without readings with another's", async () => {
    const user = await makeUser("Europe/Berlin");
    await seedLipids(user.id);
    await db().biomarker.create({
      data: { userId: user.id, name: "Chol", unit: "mg/dL" },
    });
    const hit = await fetchId(user.id, "lab:Chol");
    expect(hit.title).toBe("Not found");
    expect(hit.metadata.reason).toBe("analyte_not_found");
  });
});

describe("one record carries one day", () => {
  it("dates a visit the same in its title and in every link to it", async () => {
    const user = await makeUser("Pacific/Auckland", {
      modulePreferencesJson: { vaccinations: true },
    });
    // Nine in the morning of the 12th in Auckland, still the 11th in UTC.
    const visit = await db().encounter.create({
      data: {
        userId: user.id,
        kind: "ROUTINE",
        status: "DONE",
        occurredAt: new Date("2026-03-11T20:00:00Z"),
      },
    });
    const drawn = await db().labResult.create({
      data: {
        userId: user.id,
        analyte: "TSH",
        value: 2,
        unit: "mU/L",
        takenAt: new Date("2026-03-11T19:30:00Z"),
      },
    });
    const condition = await db().illnessEpisode.create({
      data: {
        userId: user.id,
        label: "Knee pain",
        type: "INJURY",
        onsetAt: new Date("2026-03-10T21:00:00Z"),
      },
    });
    const dose = await db().vaccinationRecord.create({
      data: {
        userId: user.id,
        vaccineName: "Tetanus",
        occurredAt: new Date("2026-03-12T00:00:00Z"),
        encounterId: visit.id,
      },
    });
    for (const [targetKind, id] of [
      ["labResult", drawn.id],
      ["conditionEpisode", condition.id],
    ] as const) {
      await linkTargets(db(), {
        userId: user.id,
        sourceKind: "encounter",
        sourceId: visit.id,
        targetKind,
        targetIds: [id],
      });
    }

    const own = await fetchId(user.id, `visit:${visit.id}`);
    expect(own.title).toContain("2026-03-12");
    expect(own.metadata.occurredAt).toBe("2026-03-12T09:00:00+13:00");
    expect(
      Object.fromEntries(own.metadata.links!.map((l) => [l.kind, l.date])),
    ).toEqual({
      lab: "2026-03-12",
      condition: "2026-03-11",
      vaccination: "2026-03-12",
    });
    for (const id of [
      `labresult:${drawn.id}`,
      `condition:${condition.id}`,
      `vaccination:${dose.id}`,
    ]) {
      const link = (await fetchId(user.id, id)).metadata.links!.find(
        (l) => l.kind === "visit",
      );
      expect(link?.date, id).toBe("2026-03-12");
    }
    expect((await fetchId(user.id, `labresult:${drawn.id}`)).text).toContain(
      "measured 2026-03-12",
    );
    const { visits } = await call<{ visits: Array<{ occurredAt: string }> }>(
      user.id,
      "get_visits",
      { months: 60 },
    );
    expect(visits[0].occurredAt).toBe("2026-03-12T09:00:00+13:00");
  });

  it("keeps a plain date on its day west of UTC", async () => {
    const user = await makeUser("America/Los_Angeles", {
      modulePreferencesJson: { vaccinations: true },
    });
    const dated = await db().inboundDocument.create({
      data: {
        userId: user.id,
        title: "Lab report",
        mimeType: "application/pdf",
        byteSize: 3,
        contentEncrypted: encryptToBytes("pdf"),
        documentDate: new Date("2026-03-12T12:00:00Z"),
      },
    });
    const drawn = await db().labResult.create({
      data: {
        userId: user.id,
        analyte: "TSH",
        value: 2,
        unit: "mU/L",
        // A report that states the date only.
        takenAt: new Date("2026-03-12T00:00:00Z"),
      },
    });
    const dose = await db().vaccinationRecord.create({
      data: {
        userId: user.id,
        vaccineName: "Tetanus",
        occurredAt: new Date("2026-03-12T00:00:00Z"),
      },
    });
    await linkTargets(db(), {
      userId: user.id,
      sourceKind: "labResult",
      sourceId: drawn.id,
      targetKind: "document",
      targetIds: [dated.id],
    });
    const lab = await fetchId(user.id, `labresult:${drawn.id}`);
    expect(lab.text).toContain("measured 2026-03-12");
    expect(lab.metadata.links!.map((l) => l.date)).toEqual(["2026-03-12"]);
    expect((await fetchId(user.id, `vaccination:${dose.id}`)).title).toContain(
      "2026-03-12",
    );
    const report = await fetchId(user.id, `document:${dated.id}`);
    expect(report.title).toContain("2026-03-12");
    expect(report.metadata.links!.map((l) => l.date)).toEqual(["2026-03-12"]);
  });

  it("names a linked medication that is over as over", async () => {
    const user = await makeUser("Europe/Berlin");
    const ended = await db().medication.create({
      data: {
        userId: user.id,
        name: "Ibuprofen",
        dose: "400mg",
        startsOn: new Date("2024-01-01T00:00:00Z"),
        endsOn: new Date("2024-01-10T00:00:00Z"),
      },
    });
    const plan = await db().inboundDocument.create({
      data: {
        userId: user.id,
        title: "Plan",
        mimeType: "application/pdf",
        byteSize: 3,
        contentEncrypted: encryptToBytes("pdf"),
      },
    });
    await linkTargets(db(), {
      userId: user.id,
      sourceKind: "medication",
      sourceId: ended.id,
      targetKind: "document",
      targetIds: [plan.id],
    });
    const { metadata } = await fetchId(user.id, `document:${plan.id}`);
    expect(metadata.links!.map((l) => l.label)).toEqual([
      "Ibuprofen 400mg (ended 2024-01-10)",
    ]);
  });
});

describe("a recorded pregnancy is named", () => {
  it("answers get_cycle, the inventory and fetch without a logged cycle", async () => {
    const user = await makeUser("Europe/Berlin", { gender: "FEMALE" });
    const due = new Date(Date.now() + 100 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    await db().cycleProfile.create({
      data: {
        userId: user.id,
        cycleTrackingEnabled: true,
        ...pregnancyWriteData({
          reproductiveState: "PREGNANT",
          pregnancyStartDate: null,
          pregnancyDueDate: due,
          deliveryDate: null,
          postpartumWeeks: 12,
        }),
      },
    });
    const cycle = await call<{
      present: boolean;
      data: { pregnancy: { state: string; dueDate: string } };
    }>(user.id, "get_cycle");
    expect(cycle.present).toBe(true);
    expect(cycle.data.pregnancy).toMatchObject({
      state: "PREGNANT",
      dueDate: due,
    });
    const { metrics } = await call<{
      metrics: Array<{ tool: string; present: boolean }>;
    }>(user.id, "list_metrics");
    expect(metrics.find((m) => m.tool === "get_cycle")?.present).toBe(true);
    const hit = await fetchId(user.id, "domain:menstrual cycle & phase");
    expect(hit.text).toContain(`a pregnancy is recorded`);
    expect(hit.text).toContain(due);
  });
});

describe("a stated range older than the daily summaries", () => {
  // Five years back from this moment the summaries start, on 2021-06-29.
  const NOW = new Date("2026-06-28T10:00:00Z");
  type Side = { count: number; mean: number; min: number; max: number } | null;

  async function seedDays(
    userId: string,
    type: "WEIGHT" | "ACTIVITY_STEPS" | "PULSE",
    from: string,
    values: number[],
    source: "MANUAL" | "WITHINGS" = "MANUAL",
  ) {
    await db().measurement.createMany({
      data: values.map((value, i) => ({
        userId,
        type,
        value,
        unit: type === "WEIGHT" ? "kg" : type === "PULSE" ? "bpm" : "steps",
        source,
        measuredAt: new Date(Date.parse(`${from}T09:00:00Z`) + i * 86_400_000),
      })),
    });
  }
  const compare = async (
    userId: string,
    metric: string,
    a: [string, string],
    b: [string, string],
  ) => {
    const range = ([from, to]: [string, string]) => ({
      from: `${from}T00:00:00Z`,
      to: `${to}T23:59:59Z`,
    });
    return call<{ present: boolean; a: Side; b: Side }>(
      userId,
      "compare_metric",
      { metric, range: range(a), rangeB: range(b) },
    );
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  });

  it("is read from its readings, on both sides of the edge and across it", async () => {
    const user = await makeUser("Europe/Berlin");
    await seedDays(user.id, "WEIGHT", "2019-03-01", [90, 91, 92, 93]);
    await seedDays(user.id, "WEIGHT", "2021-06-26", [80, 81, 82, 83, 84, 85]);
    await recomputeUserRollups(user.id, { granularities: ["DAY"] });
    // Six years back nothing is summarised.
    expect(
      await db().measurementRollup.count({
        where: { userId: user.id, bucketStart: { lt: new Date("2021-06-29") } },
      }),
    ).toBe(0);
    // Buckets the moving window has passed stay behind; they count once.
    await recomputeUserRollups(user.id, {
      granularities: ["DAY"],
      from: new Date("2021-06-27"),
      to: new Date("2021-06-29"),
    });

    const answer = await compare(
      user.id,
      "weight",
      ["2019-03-02", "2019-03-03"],
      ["2021-06-27", "2021-06-30"],
    );
    expect(answer.present).toBe(true);
    expect(answer.a).toMatchObject({ count: 2, mean: 91.5, min: 91, max: 92 });
    expect(answer.b).toMatchObject({ count: 4, mean: 82.5, min: 81, max: 84 });
  });

  it("counts a daily total that old as well", async () => {
    const user = await makeUser("Europe/Berlin");
    await seedDays(user.id, "ACTIVITY_STEPS", "2019-03-01", [4000, 6000]);
    const answer = await compare(
      user.id,
      "steps",
      ["2019-03-01", "2019-03-02"],
      ["2019-04-01", "2019-04-02"],
    );
    expect(answer.a).toMatchObject({ count: 2, mean: 5000 });
  });

  it.each(["WEIGHT", "PULSE"] as const)(
    "gives a %s day the figures the summaries would",
    async (type) => {
      const user = await makeUser("Europe/Berlin");
      await seedDays(user.id, type, "2019-03-01", [70, 71, 72]);
      await seedDays(user.id, type, "2019-03-02", [60, 61], "WITHINGS");
      const span = {
        userId: user.id,
        type,
        from: new Date("2019-03-01"),
        to: new Date("2019-03-04"),
      };
      const live = await readCanonicalDays(span);
      await recomputeUserRollups(user.id, {
        granularities: ["DAY"],
        from: span.from,
        to: span.to,
      });
      const summarised = await readCanonicalRollupBuckets({
        ...span,
        granularity: "DAY",
      });
      expect(live).toHaveLength(3);
      expect(summarised).toHaveLength(3);
      for (const [i, day] of live.entries()) {
        expect(summarised[i]).toMatchObject({
          bucketStart: day.bucketStart,
          count: day.count,
          mean: day.mean,
          minValue: day.minValue,
          maxValue: day.maxValue,
        });
      }
    },
  );
});

describe("a module that is switched off", () => {
  async function seedEverything(modules: Record<string, boolean>, age = 0) {
    const user = await makeUser("Europe/Berlin", {
      gender: "FEMALE",
      modulePreferencesJson: modules,
    });
    const at = (days: number) =>
      new Date(Date.now() - (days + age) * 86_400_000);
    const medication = await db().medication.create({
      data: {
        userId: user.id,
        name: "Dailyx",
        dose: "5 mg",
        startsOn: at(20),
        schedules: {
          create: { windowStart: "08:00", windowEnd: "10:00" },
        },
      },
    });
    await db().medicationIntakeEvent.createMany({
      data: [2, 3, 4].map((days) => ({
        userId: user.id,
        medicationId: medication.id,
        scheduledFor: at(days),
        takenAt: at(days),
      })),
    });
    await db().measurement.createMany({
      data: [
        {
          userId: user.id,
          type: "BLOOD_GLUCOSE" as const,
          value: 97,
          unit: "mg/dL",
          glucoseContext: "FASTING" as const,
          measuredAt: at(2),
        },
        {
          userId: user.id,
          type: "BLOOD_PRESSURE_SYS" as const,
          value: 133,
          unit: "mmHg",
          measuredAt: at(2),
        },
        {
          userId: user.id,
          type: "BLOOD_PRESSURE_DIA" as const,
          value: 89,
          unit: "mmHg",
          measuredAt: at(2),
        },
      ],
    });
    await db().workout.create({
      data: {
        userId: user.id,
        sportType: "running",
        startedAt: at(2),
        endedAt: new Date(at(2).getTime() + 1_800_000),
        durationSec: 1800,
      },
    });
    return user;
  }

  const ROWS = [
    ["medications", "metric:compliance", /taken|Dailyx/],
    ["medications", "domain:medication compliance", /taken|Dailyx/],
    ["glucose", "metric:glucose", /97/],
    ["glucose", "domain:glucose", /97/],
    ["workouts", "metric:workouts", /running/i],
    ["workouts", "domain:workouts & training", /running/i],
  ] as const;

  it.each(ROWS)("(%s) keeps %s back", async (module, id, figure) => {
    const on = await seedEverything({ [module]: true });
    expect((await fetchId(on.id, id)).text).toMatch(figure);

    const off = await seedEverything({ [module]: false });
    const hit = await fetchId(off.id, id);
    expect(hit.text).toContain("not shared");
    expect(hit.text).not.toMatch(figure);
    expect(hit.metadata.present).toBe(false);
  });

  it.each(ROWS)(
    "(%s) says of %s that it is not shared when the newest record is older than the window",
    async (module, id) => {
      const off = await seedEverything({ [module]: false }, 40);
      const { text } = await fetchId(off.id, id);
      expect(text).toContain("not shared");
      expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    },
  );

  it("gives neither a count nor a date of older records in the inventory", async () => {
    const off = await seedEverything(
      { medications: false, workouts: false, glucose: false },
      40,
    );
    const { metrics } = await call<{
      metrics: Array<{ tool: string; availability?: unknown }>;
    }>(off.id, "list_metrics");
    for (const tool of [
      "get_medication_compliance",
      "get_workouts",
      "get_glucose_panel",
    ]) {
      const row = metrics.find((m) => m.tool === tool);
      expect(JSON.stringify(row?.availability ?? null)).not.toMatch(
        /count|Date/,
      );
    }
  });

  it("does not count its records in the inventory either", async () => {
    const off = await seedEverything({ medications: false });
    const { metrics } = await call<{
      metrics: Array<{ tool: string; present: boolean; count?: number }>;
    }>(off.id, "list_metrics");
    const row = metrics.find((m) => m.tool === "get_medication_compliance");
    expect(row?.present ?? false).toBe(false);
    expect(row?.count).toBeUndefined();
  });

  it("names no general limit beside a blood pressure", async () => {
    // 133/89 is graded against 140/90 in the app; the lower band of the
    // reference table would call it raised here only.
    const user = await seedEverything({});
    const { text } = await fetchId(user.id, "metric:bp");
    expect(text).toMatch(/systolic 133/);
    expect(text).not.toContain("General adult reference");
  });
});
