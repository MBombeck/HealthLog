/**
 * Which kinds of measurement a grant over some sections of a record opens.
 *
 * The measurement table holds rows of three sections: readings, but also the
 * questionnaire totals, the State of Mind valence and mindful minutes (mind)
 * and the menopause states (cycle). A grant over the readings alone reads
 * and writes the readings; the others need their own section, on every route
 * that answers from the table.
 *
 * Driven through the real route handlers, every list mode on its own: each
 * mode builds its own query, so one filtered mode proves nothing about the
 * next.
 *
 * The readiness HealthLog stores each night blends in the mood and opens to a
 * grant over the whole record only, while a device's recovery of the same
 * kind is a reading.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import type { MeasurementType } from "@/generated/prisma/client";
import { getUnitForType } from "@/lib/measurements/unit-map";
import { recomputeUserRollups } from "@/lib/rollups/measurement-rollups";
import { SHARE_DOMAINS, type ShareDomain } from "@/lib/sharing/scope";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";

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

const OWNER = "type-domain-owner";
const DELEGATE = "type-domain-delegate";

/** Every fenced kind with a plausible value, and the section it belongs to. */
const FENCED = {
  PHQ9_SCORE: { value: 7, domain: "mind" },
  GAD7_SCORE: { value: 6, domain: "mind" },
  WHO5_SCORE: { value: 40, domain: "mind" },
  SCI_SCORE: { value: 20, domain: "mind" },
  STATE_OF_MIND_VALENCE: { value: -0.4, domain: "mind" },
  MINDFUL_MINUTES: { value: 12, domain: "mind" },
  MENOPAUSAL_STATE: { value: 2, domain: "cycle" },
  BLEEDING_AFTER_MENOPAUSE: { value: 1, domain: "cycle" },
} as const satisfies Partial<
  Record<MeasurementType, { value: number; domain: ShareDomain }>
>;
type Fenced = keyof typeof FENCED;
const FENCED_TYPES = Object.keys(FENCED) as Fenced[];

/** The calendar day `n` days ago; the record's zone is UTC. */
const daysAgo = (n: number) =>
  new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

/** The day every kind was recorded on, and one that holds fenced rows only. */
const FULL_DAY = daysAgo(20);
const FENCED_ONLY_DAY = daysAgo(18);
const FREE_INSTANT = `${daysAgo(10)}T10:00:00Z`;
const FROM = daysAgo(28);
const TO = daysAgo(2);
const WINDOW = `from=${FROM}T00:00:00Z&to=${TO}T00:00:00Z`;
/** Longer than the day cap, so the series read steps up to the rollups. */
const LONG_WINDOW = `from=${daysAgo(2500)}T00:00:00Z&to=${TO}T00:00:00Z`;

type Handler = (request: never, context: never) => Promise<Response>;

async function call(
  handler: Handler,
  path: string,
  params: Record<string, string> = {},
  body?: unknown,
) {
  const res = await handler(
    new Request(
      `http://localhost${path}`,
      body === undefined
        ? undefined
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          },
    ) as never,
    { params: Promise.resolve(params) } as never,
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const json = (await res.json()) as any;
  return { status: res.status, data: json.data, meta: json.meta };
}

async function route(path: string, verb = "GET"): Promise<Handler> {
  const { NextRequest } = await import("next/server");
  const modules: Record<string, () => Promise<unknown>> = {
    list: () => import("@/app/api/measurements/route"),
    one: () => import("@/app/api/measurements/[id]/route"),
    batch: () => import("@/app/api/measurements/series-batch/route"),
    provenance: () => import("@/app/api/measurements/provenance/route"),
    compare: () => import("@/app/api/measurements/provenance/compare/route"),
    records: () => import("@/app/api/personal-records/route"),
    day: () => import("@/app/api/day/[date]/route"),
    index: () => import("@/app/api/day/index/route"),
    notable: () => import("@/app/api/day/notable/route"),
    reminders: () => import("@/app/api/measurement-reminders/route"),
    reminder: () => import("@/app/api/measurement-reminders/[id]/route"),
    history: () => import("@/app/api/measurement-reminders/[id]/history/route"),
    screenTime: () => import("@/app/api/screen-time/route"),
    rating: () => import("@/app/api/sleep/rating/route"),
    intraday: () => import("@/app/api/insights/intraday/route"),
  };
  const mod = (await modules[path]()) as Record<string, Handler>;
  return ((request: Request, context: never) =>
    mod[verb](new NextRequest(request) as never, context)) as never;
}

async function signIn(userId: string) {
  const session = await getPrismaClient().session.create({
    data: { userId, expiresAt: new Date(Date.now() + 86_400_000) },
  });
  cookieJar.set("healthlog_session", session.id);
  return session;
}

/** Sign in as the delegate and switch into the owner's record. */
async function switchInto(
  access: "READ" | "WRITE" | "MANAGE",
  scope: ShareDomain[] | null,
) {
  const { inviteGrant, acceptGrant } = await import("@/lib/sharing/grants");
  const invited = await inviteGrant({
    grantorId: OWNER,
    granteeId: DELEGATE,
    access,
    scope,
  });
  await acceptGrant({ grantId: invited.id, granteeId: DELEGATE });
  await switchSessionTo((await signIn(DELEGATE)).id, OWNER);
}

interface Seeded {
  rows: Record<Fenced | "WEIGHT", string>;
  screeningReminder: string;
  weightReminder: string;
}

async function seedRecord(): Promise<Seeded> {
  const prisma = getPrismaClient();
  for (const id of [OWNER, DELEGATE]) {
    await prisma.user.create({
      data: {
        id,
        username: id,
        email: `${id}@example.test`,
        timezone: "UTC",
        // Every module on, so nothing is missing for a second reason.
        modulePreferencesJson: { mentalHealth: true, mood: true, cycle: true },
      },
    });
  }
  const rows: Record<string, string> = {};
  const kinds: Array<[MeasurementType, number]> = [
    ["WEIGHT", 80],
    ...FENCED_TYPES.map((t) => [t, FENCED[t].value] as [Fenced, number]),
  ];
  for (const [type, value] of kinds) {
    const row = await prisma.measurement.create({
      data: {
        userId: OWNER,
        type,
        value,
        unit: getUnitForType(type),
        source: "MANUAL",
        measuredAt: new Date(`${FULL_DAY}T10:00:00Z`),
      },
    });
    rows[type] = row.id;
    if (type !== "WEIGHT") {
      await prisma.measurement.create({
        data: {
          userId: OWNER,
          type,
          value,
          unit: getUnitForType(type),
          source: "APPLE_HEALTH",
          measuredAt: new Date(`${FENCED_ONLY_DAY}T10:00:00Z`),
        },
      });
    }
  }
  for (const metricType of ["WEIGHT", "MINDFUL_MINUTES"] as const) {
    await prisma.personalRecord.create({
      data: {
        userId: OWNER,
        metricType,
        direction: "MAX",
        value: 90,
        unit: getUnitForType(metricType),
        achievedAt: new Date(`${FULL_DAY}T10:00:00Z`),
      },
    });
  }
  const reminder = async (label: string, measurementType: MeasurementType) => {
    const occurredAt = new Date(`${FENCED_ONLY_DAY}T11:00:00Z`);
    const created = await prisma.measurementReminder.create({
      data: {
        userId: OWNER,
        label,
        measurementType,
        intervalDays: 30,
        lastSatisfiedAt: occurredAt,
        events: {
          create: {
            userId: OWNER,
            kind: "SATISFIED",
            occurredAt:
              measurementType === "WEIGHT"
                ? new Date(`${FULL_DAY}T11:00:00Z`)
                : occurredAt,
            onTime: true,
            source: "auto",
          },
        },
      },
    });
    return created.id;
  };
  return {
    rows: rows as Seeded["rows"],
    screeningReminder: await reminder("Mood check-in", "PHQ9_SCORE"),
    weightReminder: await reminder("Weigh in", "WEIGHT"),
  };
}

let seeded: Seeded;

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
  seeded = await seedRecord();
});

const typesOf = (rows: Array<{ type: string }>) =>
  [...new Set(rows.map((r) => r.type))].sort();

/**
 * Everything the routes answer about one kind, as "is it there": one key per
 * read, so a failure names the read that differs.
 */
async function reachOf(type: Fenced): Promise<Record<string, boolean>> {
  const list = async (query: string) => {
    const { status, data } = await call(
      await route("list"),
      `/api/measurements?${query}`,
    );
    expect(status, query).toBe(200);
    return data as {
      measurements: Array<{ type: string }>;
      meta: { total: number };
    };
  };
  const has = (rows: Array<{ type: string }>) =>
    rows.some((r) => r.type === type);

  const reach: Record<string, boolean> = {};
  reach["list, no type"] = has((await list("limit=100")).measurements);
  const typed = await list(`type=${type}`);
  expect(typed.measurements.length > 0).toBe(typed.meta.total > 0);
  reach["list, type"] = typed.meta.total > 0;
  reach["aggregate, no type"] = has(
    (await list(`aggregate=daily&${WINDOW}`)).measurements,
  );
  reach["aggregate, type"] = has(
    (await list(`aggregate=weekly&type=${type}&${WINDOW}`)).measurements,
  );
  reach["chart series"] = has(
    (await list(`source=rollup&aggregate=daily&type=${type}&${WINDOW}`))
      .measurements,
  );
  reach["chart series, all time"] = has(
    (await list(`source=rollup&aggregate=daily&type=${type}&${LONG_WINDOW}`))
      .measurements,
  );
  reach["grouped by day"] = has(
    (await list(`groupBy=day&type=${type}`)).measurements,
  );
  reach["one day's samples"] = has(
    (await list(`dayKey=${FULL_DAY}&type=${type}`)).measurements,
  );

  const one = await call(
    await route("one"),
    `/api/measurements/${seeded.rows[type]}`,
    { id: seeded.rows[type] },
  );
  // Never a refusal that would confirm the row exists.
  expect([200, 404]).toContain(one.status);
  reach["one reading"] = one.status === 200;

  const batch = await call(
    await route("batch"),
    `/api/measurements/series-batch?types=WEIGHT,${type}&${WINDOW}`,
  );
  expect(batch.status).toBe(200);
  expect(batch.data.series.WEIGHT).toHaveLength(1);
  // The key stays, so a client indexing the map by its request finds a list.
  expect(Array.isArray(batch.data.series[type])).toBe(true);
  reach["series batch"] = batch.data.series[type].length > 0;

  const provenance = await call(
    await route("provenance"),
    `/api/measurements/provenance?type=${type}&date=${FULL_DAY}`,
  );
  expect(provenance.status).toBe(200);
  reach["provenance"] = provenance.data.sources.length > 0;

  const compare = await call(
    await route("compare"),
    `/api/measurements/provenance/compare?type=${type}&from=${FROM}&to=${TO}`,
  );
  expect(compare.status).toBe(200);
  reach["source comparison"] =
    compare.data.sources.length > 0 || compare.data.days.length > 0;

  const day = await call(await route("day"), `/api/day/${FULL_DAY}`, {
    date: FULL_DAY,
  });
  expect(day.status).toBe(200);
  expect(typesOf(day.data.values)).toContain("WEIGHT");
  expect(day.data.counts.values).toBe(day.data.values.length);
  reach["day values"] = has(day.data.values);
  reach["day observations"] = has(day.data.notable);
  return reach;
}

/** The reads that answer about a set of kinds at once. */
async function sharedReach() {
  const index = await call(
    await route("index"),
    `/api/day/index?from=${FROM}&to=${TO}`,
  );
  expect(index.status).toBe(200);
  const day = await call(await route("day"), `/api/day/${FENCED_ONLY_DAY}`, {
    date: FENCED_ONLY_DAY,
  });
  const records = await call(await route("records"), "/api/personal-records");
  const mindful = await call(
    await route("records"),
    "/api/personal-records?metricType=MINDFUL_MINUTES",
  );
  const reminders = await call(
    await route("reminders"),
    "/api/measurement-reminders",
  );
  const byId = { id: seeded.screeningReminder };
  const reminder = await call(
    await route("reminder"),
    `/api/measurement-reminders/${byId.id}`,
    byId,
  );
  const history = await call(
    await route("history"),
    `/api/measurement-reminders/${byId.id}/history`,
    byId,
  );
  const plain = await call(
    await route("list"),
    "/api/measurements?limit=1&offset=0",
  );
  return {
    fencedDay: (index.data.days[FENCED_ONLY_DAY] ?? []) as string[],
    checkupsOnFencedDay: (day.data.events as Array<{ kind: string }>).filter(
      (e) => e.kind === "checkup",
    ).length,
    records: (records.data as Array<{ metricType: string }>)
      .map((r) => r.metricType)
      .sort(),
    mindfulRecords: mindful.data.length as number,
    reminders: (reminders.data as Array<{ label: string }>)
      .map((r) => r.label)
      .sort(),
    screeningReminder: reminder.status,
    screeningHistory: history.status,
    total: plain.data.meta.total as number,
  };
}

describe("a grant over the readings alone", () => {
  it.each(FENCED_TYPES)("answers nothing about %s", async (type) => {
    await switchInto("READ", ["measurements"]);
    const reach = await reachOf(type);
    expect(Object.keys(reach).filter((read) => reach[read])).toEqual([]);
  });

  it("does not count, date or list them either", async () => {
    await switchInto("READ", ["measurements"]);
    expect(await sharedReach()).toEqual({
      fencedDay: [],
      checkupsOnFencedDay: 0,
      records: ["WEIGHT"],
      mindfulRecords: 0,
      reminders: ["Weigh in"],
      screeningReminder: 404,
      screeningHistory: 404,
      total: 1,
    });
  });

  it("still reads its readings and their reminder", async () => {
    await switchInto("READ", ["measurements"]);
    const weight = await call(
      await route("one"),
      `/api/measurements/${seeded.rows.WEIGHT}`,
      { id: seeded.rows.WEIGHT },
    );
    expect(weight.status).toBe(200);
    const reminder = await call(
      await route("reminder"),
      `/api/measurement-reminders/${seeded.weightReminder}`,
      { id: seeded.weightReminder },
    );
    expect(reminder.status).toBe(200);
  });
});

describe("a grant that also opens the kind's own section", () => {
  it.each(FENCED_TYPES)("reads %s", async (type) => {
    await switchInto("READ", ["measurements", FENCED[type].domain]);
    const reach = await reachOf(type);
    expect(reach["list, no type"]).toBe(true);
    expect(reach["list, type"]).toBe(true);
    expect(reach["one reading"]).toBe(true);
    expect(reach["series batch"]).toBe(true);
    expect(reach["provenance"]).toBe(true);
    expect(reach["day values"]).toBe(true);
  });

  it("does not open the other section with it", async () => {
    await switchInto("READ", ["measurements", "mind"]);
    expect((await reachOf("PHQ9_SCORE"))["list, no type"]).toBe(true);
    expect((await reachOf("MENOPAUSAL_STATE"))["list, no type"]).toBe(false);
  });
});

describe("the owner and a grant over the whole record", () => {
  const everything = {
    fencedDay: ["values", "checkups"],
    checkupsOnFencedDay: 1,
    records: ["MINDFUL_MINUTES", "WEIGHT"],
    mindfulRecords: 1,
    reminders: ["Mood check-in", "Weigh in"],
    screeningReminder: 200,
    screeningHistory: 200,
    total: 1 + 2 * FENCED_TYPES.length,
  };

  it("are unchanged for the owner", async () => {
    await signIn(OWNER);
    expect(await sharedReach()).toEqual(everything);
    expect((await reachOf("PHQ9_SCORE"))["list, type"]).toBe(true);
  });

  it.each(["READ", "MANAGE"] as const)(
    "are unchanged for %s over everything",
    async (access) => {
      await switchInto(access, null);
      expect(await sharedReach()).toEqual(everything);
      expect((await reachOf("PHQ9_SCORE"))["list, type"]).toBe(true);
    },
  );
});

describe("writing", () => {
  const entry = (type: Fenced, measuredAt = FREE_INSTANT) => ({
    type,
    value: FENCED[type].value,
    measuredAt,
  });
  const post = async (body: unknown) =>
    call(await route("list", "POST"), "/api/measurements", {}, body);
  const countAll = () =>
    getPrismaClient().measurement.count({ where: { userId: OWNER } });

  it.each(FENCED_TYPES)(
    "refuses %s under a write grant over the readings",
    async (type) => {
      await switchInto("WRITE", ["measurements"]);
      const before = await countAll();
      const single = await post(entry(type));
      expect(single.status).toBe(403);
      // Not `sharing.access.denied`: a client answers that one by leaving the
      // record, and the grant is alive.
      expect(single.meta.errorCode).toBe("sharing.not_permitted");
      // An instant that is taken answers the same, so the refusal does not
      // say whether a value is there.
      const taken = await post(entry(type, `${FULL_DAY}T10:00:00Z`));
      expect(taken.status).toBe(403);
      // One entry of the list is enough, and none of it is written.
      const mixed = await post([
        { type: "WEIGHT", value: 81, measuredAt: FREE_INSTANT },
        entry(type),
      ]);
      expect(mixed.status).toBe(403);
      expect(await countAll()).toBe(before);
    },
  );

  it("writes a reading, and the fenced kind once its section is open", async () => {
    await switchInto("WRITE", ["measurements", "mind"]);
    const weight = await post({
      type: "WEIGHT",
      value: 81,
      measuredAt: FREE_INSTANT,
    });
    expect(weight.status).toBe(201);
    expect((await post(entry("MINDFUL_MINUTES"))).status).toBe(201);
    expect((await post(entry("MENOPAUSAL_STATE"))).status).toBe(403);
  });
});

describe("the readiness HealthLog stores", () => {
  /** A day with both, a day with the readiness alone, a day long ago. */
  const BOTH_DAY = FULL_DAY;
  const ALONE_DAY = daysAgo(16);
  const OLD_DAY = daysAgo(1200);
  const DEVICE = 77;
  const READINESS = [41, 42, 43];
  /** Every section ticked is still not the whole record. */
  const EVERY_SECTION = [...SHARE_DOMAINS];

  const ids: { readiness: string; device: string } = {
    readiness: "",
    device: "",
  };

  beforeEach(async () => {
    const prisma = getPrismaClient();
    const add = async (
      day: string,
      value: number,
      source: "COMPUTED" | "WHOOP",
    ) =>
      (
        await prisma.measurement.create({
          data: {
            userId: OWNER,
            type: "RECOVERY_SCORE",
            value,
            unit: "score",
            source,
            measuredAt: new Date(`${day}T12:00:00Z`),
          },
        })
      ).id;
    ids.readiness = await add(BOTH_DAY, READINESS[0], "COMPUTED");
    ids.device = await add(BOTH_DAY, DEVICE, "WHOOP");
    await add(ALONE_DAY, READINESS[1], "COMPUTED");
    await add(OLD_DAY, READINESS[2], "COMPUTED");
    // The long range is served from the rollups, which hold one pick per day.
    await recomputeUserRollups(OWNER, {
      types: ["RECOVERY_SCORE"],
      from: new Date(`${daysAgo(1300)}T00:00:00Z`),
    });
  });

  const listed = async (query: string): Promise<number[]> => {
    const { status, data } = await call(
      await route("list"),
      `/api/measurements?${query}`,
    );
    expect(status, query).toBe(200);
    return (data.measurements as Array<{ type: string; value: number }>)
      .filter((r) => r.type === "RECOVERY_SCORE")
      .map((r) => r.value);
  };
  const dayOf = async (date: string) =>
    (await call(await route("day"), `/api/day/${date}`, { date })).data;
  const dayValues = async (date: string): Promise<number[]> =>
    ((await dayOf(date)).values as Array<{ type: string; value: number }>)
      .filter((v) => v.type === "RECOVERY_SCORE")
      .map((v) => v.value);
  const compared = async () =>
    (
      await call(
        await route("compare"),
        `/api/measurements/provenance/compare?type=RECOVERY_SCORE&from=${FROM}&to=${TO}`,
      )
    ).data;

  /** The recovery values one read answers with. */
  const READS: Record<string, () => Promise<unknown>> = {
    "list, no type": () => listed("limit=100"),
    "list, type": () => listed("type=RECOVERY_SCORE"),
    "list, the readiness by its source": () =>
      listed("type=RECOVERY_SCORE&sourceEq=COMPUTED"),
    "aggregate, no type": () => listed(`aggregate=daily&${WINDOW}`),
    "aggregate, type": () =>
      listed(`aggregate=daily&type=RECOVERY_SCORE&${WINDOW}`),
    "chart series": () =>
      listed(`source=rollup&aggregate=daily&type=RECOVERY_SCORE&${WINDOW}`),
    "chart series, all time": () =>
      listed(
        `source=rollup&aggregate=daily&type=RECOVERY_SCORE&${LONG_WINDOW}`,
      ),
    "series batch": async () =>
      (
        await call(
          await route("batch"),
          `/api/measurements/series-batch?types=RECOVERY_SCORE&${WINDOW}`,
        )
      ).data.series.RECOVERY_SCORE.map((r: { value: number }) => r.value),
    "one reading": async () => {
      const { status, data } = await call(
        await route("one"),
        `/api/measurements/${ids.readiness}`,
        { id: ids.readiness },
      );
      expect([200, 404]).toContain(status);
      const device = await call(
        await route("one"),
        `/api/measurements/${ids.device}`,
        { id: ids.device },
      );
      return [...(status === 200 ? [data.value] : []), device.data.value];
    },
    provenance: async () => {
      const out: number[] = [];
      for (const date of [ALONE_DAY, BOTH_DAY]) {
        const { data } = await call(
          await route("provenance"),
          `/api/measurements/provenance?type=RECOVERY_SCORE&date=${date}`,
        );
        out.push(...data.sources.map((r: { value: number }) => r.value));
      }
      return out;
    },
    "source comparison": async () =>
      (await compared()).days.flatMap(
        (d: { a: number | null; b: number | null }) =>
          [d.a, d.b].filter((v) => v !== null),
      ),
    "day values": async () => [
      ...(await dayValues(ALONE_DAY)),
      ...(await dayValues(BOTH_DAY)),
    ],
  };

  it.each(Object.keys(READS))(
    "keeps to the device's recovery without the whole record: %s",
    async (read) => {
      await switchInto("READ", ["measurements"]);
      expect(await READS[read]()).toEqual(
        read === "list, the readiness by its source" ? [] : [DEVICE],
      );
    },
  );

  it("does not count, date or name it either", async () => {
    await switchInto("READ", ["measurements"]);
    const typed = await call(
      await route("list"),
      "/api/measurements?type=RECOVERY_SCORE&limit=1",
    );
    expect(typed.data.meta.total).toBe(1);
    const index = await call(
      await route("index"),
      `/api/day/index?from=${FROM}&to=${TO}`,
    );
    expect(index.data.days[ALONE_DAY]).toBeUndefined();
    expect(index.data.days[BOTH_DAY]).toContain("values");
    // The first reading ever is the readiness of the old day, the first the
    // delegate may know of is the device's.
    expect((await dayOf(OLD_DAY)).notable).toEqual([]);
    expect((await dayOf(BOTH_DAY)).notable).toContainEqual(
      expect.objectContaining({ kind: "firstValue", type: "RECOVERY_SCORE" }),
    );
    expect((await compared()).sources).toEqual([{ source: "WHOOP", days: 1 }]);
  });

  it("stays closed with every section ticked", async () => {
    await switchInto("READ", EVERY_SECTION);
    expect(await READS["list, type"]()).toEqual([DEVICE]);
    expect(await READS["day values"]()).toEqual([DEVICE]);
  });

  it.each(["owner", "whole record"] as const)(
    "is unchanged for the %s",
    async (reader) => {
      if (reader === "owner") await signIn(OWNER);
      else await switchInto("READ", null);
      const all = (values: unknown) => [...(values as number[])].sort();
      expect(all(await READS["list, type"]())).toEqual([...READINESS, DEVICE]);
      expect(all(await READS["one reading"]())).toEqual([41, DEVICE]);
      expect(all(await READS["chart series"]())).toEqual([42, DEVICE]);
      expect(await READS["chart series, all time"]()).toContain(43);
      expect(all(await READS["provenance"]())).toEqual([41, 42, DEVICE]);
      // The day shows it with the scores, never among the values.
      expect(await READS["day values"]()).toEqual([]);
    },
  );
});

describe("the routes that answer about fixed kinds", () => {
  const today = new Date().toISOString().slice(0, 10);
  const rate = async () =>
    call(
      await route("rating", "PUT"),
      "/api/sleep/rating",
      {},
      { date: FULL_DAY, rating: 4 },
    );
  const screenTime = async () =>
    call(await route("screenTime"), "/api/screen-time?days=30");

  beforeEach(async () => {
    await getPrismaClient().screenTimeDay.create({
      data: {
        userId: OWNER,
        day: new Date(`${FULL_DAY}T00:00:00Z`),
        partial: false,
        computedAt: new Date(`${FULL_DAY}T23:59:00Z`),
        categories: { social: 30 },
      },
    });
    await getPrismaClient().measurement.create({
      data: {
        userId: OWNER,
        type: "SCREEN_TIME",
        value: 90,
        unit: getUnitForType("SCREEN_TIME"),
        source: "HEALTH_CONNECT",
        externalId: `stats:SCREEN_TIME:${FULL_DAY}`,
        measuredAt: new Date(`${FULL_DAY}T12:00:00Z`),
      },
    });
  });

  it("answer a grant over the readings with their own kinds only", async () => {
    await switchInto("WRITE", ["measurements"]);
    const screen = await screenTime();
    expect(screen.status).toBe(200);
    expect(screen.data.days).toEqual([
      {
        day: FULL_DAY,
        partial: false,
        totalMinutes: 90,
        eveningMinutes: null,
        unlocks: null,
        categories: { social: 30 },
        apps: null,
      },
    ]);
    const rating = await rate();
    expect(rating.status).toBe(201);
    expect(rating.data).toEqual({ date: FULL_DAY, rating: 4 });
  });

  it("refuse a grant without the readings", async () => {
    await switchInto("WRITE", ["mind", "cycle"]);
    expect((await screenTime()).status).toBe(403);
    expect((await rate()).status).toBe(403);
  });

  it("keep the intraday read to the whole record at manage", async () => {
    await switchInto("WRITE", [...SHARE_DOMAINS]);
    const intraday = await call(
      await route("intraday"),
      `/api/insights/intraday?kind=hrv&date=${today}`,
    );
    expect(intraday.status).toBe(403);
  });
});
