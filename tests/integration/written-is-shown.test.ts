/**
 * What a person enters, corrects or takes back is what the record shows
 * afterwards, through the real routes on a real Postgres:
 *
 *   - correcting a mood answers with its note, as the list does,
 *   - an entry that was deleted can be entered again for the same minute,
 *   - a blood pressure whose time is corrected on one half stays one reading,
 *   - a first bleeding day deleted as a slip hands the start to the next one,
 *   - two period starts within one period are one cycle, in either order.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
      set: (name: string, value: string) => void cookieJar.set(name, value),
      delete: (name: string) => void cookieJar.delete(name),
    })),
  };
});

const USER = "user-written-is-shown";
const db = () => getPrismaClient();

beforeEach(async () => {
  await truncateAllTables(db());
  cookieJar.clear();
  headerJar.clear();
  await db().user.create({
    data: {
      id: USER,
      username: "written-is-shown",
      email: "written-is-shown@example.test",
      gender: "FEMALE",
      timezone: "UTC",
      modulePreferencesJson: { seizures: true, illness: true, cycle: true },
    },
  });
  const session = await db().session.create({
    data: { userId: USER, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (req: NextRequest, ctx: any) => Promise<Response>;

interface Answer {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any;
}

async function call(
  handler: unknown,
  method: string,
  path: string,
  body?: unknown,
  params: Record<string, string> = {},
): Promise<Answer> {
  const res = await (handler as Handler)(
    new NextRequest(`http://localhost${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { params: Promise.resolve(params) },
  );
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text).data : null };
}

/** The same minute of an earlier day, so nothing lies in the future. */
const at = (daysAgo: number, minutes = 0) =>
  new Date(
    Date.UTC(2026, 9, 20, 7, 30) - daysAgo * 86_400_000 + minutes * 60_000,
  ).toISOString();

describe("a mood entry", () => {
  const moods = async () => import("@/app/api/mood-entries/route");
  const mood = async () => import("@/app/api/mood-entries/[id]/route");

  it("answers a correction with its note and without the sealed one", async () => {
    const made = await call((await moods()).POST, "POST", "/api/mood-entries", {
      mood: "GUT",
      moodLoggedAt: at(1),
      note: "Long walk",
    });
    expect(made.status).toBe(201);
    const { id } = made.data;
    for (const body of [{ mood: "OKAY" }, { note: "Short walk" }]) {
      const edited = await call(
        (await mood()).PUT,
        "PUT",
        `/api/mood-entries/${id}`,
        body,
        { id },
      );
      expect(edited.status).toBe(200);
      const list = await call((await moods()).GET, "GET", "/api/mood-entries");
      expect(edited.data).toEqual(list.data.entries[0]);
      expect(Object.keys(edited.data)).not.toContain("noteEncrypted");
    }
  });
});

describe("an entry deleted and entered again for the same minute", () => {
  const WHEN = at(2);

  async function symptomId(): Promise<string> {
    const { POST } = await import("@/app/api/symptoms/definitions/route");
    const made = await call(POST, "POST", "/api/symptoms/definitions", {
      label: "Tinnitus",
    });
    expect(made.status).toBe(201);
    return made.data.id;
  }
  async function metricId(): Promise<string> {
    const { POST } = await import("@/app/api/custom-metrics/route");
    const made = await call(POST, "POST", "/api/custom-metrics", {
      name: "Grip",
      unit: "kg",
    });
    expect(made.status).toBe(201);
    return made.data.id;
  }

  const entries: Record<
    string,
    () => Promise<{
      add: (n: number) => Promise<Answer>;
      remove: (id: string) => Promise<Answer>;
      shown: () => Promise<number>;
    }>
  > = {
    mood: async () => {
      const list = await import("@/app/api/mood-entries/route");
      const one = await import("@/app/api/mood-entries/[id]/route");
      const path = "/api/mood-entries";
      return {
        add: (n) =>
          call(list.POST, "POST", path, {
            mood: n === 1 ? "GUT" : "OKAY",
            moodLoggedAt: WHEN,
          }),
        remove: (id) =>
          call(one.DELETE, "DELETE", `${path}/${id}`, undefined, { id }),
        shown: async () =>
          (await call(list.GET, "GET", path)).data.entries.length,
      };
    },
    measurement: async () => {
      const list = await import("@/app/api/measurements/route");
      const one = await import("@/app/api/measurements/[id]/route");
      const path = "/api/measurements";
      return {
        add: (n) =>
          call(list.POST, "POST", path, {
            type: "WEIGHT",
            value: 70 + n,
            measuredAt: WHEN,
          }),
        remove: (id) =>
          call(one.DELETE, "DELETE", `${path}/${id}`, undefined, { id }),
        shown: () =>
          db().measurement.count({ where: { userId: USER, deletedAt: null } }),
      };
    },
    symptom: async () => {
      const definitionId = await symptomId();
      const list = await import("@/app/api/symptoms/events/route");
      const one = await import("@/app/api/symptoms/events/[id]/route");
      const path = "/api/symptoms/events";
      return {
        add: (n) =>
          call(list.POST, "POST", path, {
            definitionId,
            intensity: n,
            occurredAt: WHEN,
          }),
        remove: (id) =>
          call(one.DELETE, "DELETE", `${path}/${id}`, undefined, { id }),
        shown: () =>
          db().symptomEvent.count({ where: { userId: USER, deletedAt: null } }),
      };
    },
    seizure: async () => {
      const list = await import("@/app/api/seizures/events/route");
      const one = await import("@/app/api/seizures/events/[id]/route");
      const path = "/api/seizures/events";
      return {
        add: () => call(list.POST, "POST", path, { onsetAt: WHEN }),
        remove: (id) =>
          call(one.DELETE, "DELETE", `${path}/${id}`, undefined, { id }),
        shown: () => db().seizureEvent.count({ where: { userId: USER } }),
      };
    },
    lab: async () => {
      const list = await import("@/app/api/labs/route");
      const one = await import("@/app/api/labs/[id]/route");
      const path = "/api/labs";
      return {
        add: (n) =>
          call(list.POST, "POST", path, {
            analyte: "Ferritin",
            value: 40 + n,
            unit: "ng/mL",
            takenAt: WHEN,
          }),
        remove: (id) =>
          call(one.DELETE, "DELETE", `${path}/${id}`, undefined, { id }),
        shown: () =>
          db().labResult.count({ where: { userId: USER, deletedAt: null } }),
      };
    },
    "custom metric": async () => {
      const id = await metricId();
      const list = await import("@/app/api/custom-metrics/[id]/entries/route");
      const one =
        await import("@/app/api/custom-metrics/[id]/entries/[entryId]/route");
      const path = `/api/custom-metrics/${id}/entries`;
      return {
        add: (n) =>
          call(
            list.POST,
            "POST",
            path,
            { value: 30 + n, measuredAt: WHEN },
            { id },
          ),
        remove: (entryId) =>
          call(one.DELETE, "DELETE", `${path}/${entryId}`, undefined, {
            id,
            entryId,
          }),
        shown: () =>
          db().customMetricEntry.count({
            where: { userId: USER, deletedAt: null },
          }),
      };
    },
  };

  it.each(Object.keys(entries))("%s is stored and shown once", async (kind) => {
    const entry = await entries[kind]!();
    const first = await entry.add(1);
    expect(first.status, JSON.stringify(first.data)).toBe(201);
    expect((await entry.remove(first.data.id)).status).toBeLessThan(300);
    expect(await entry.shown()).toBe(0);
    expect((await entry.add(2)).status).toBe(201);
    expect(await entry.shown()).toBe(1);
  });

  it("keeps the deleted mood deleted, and its undo beside the new one", async () => {
    const mood = await entries.mood!();
    const first = await mood.add(1);
    await mood.remove(first.data.id);
    await mood.add(2);
    const { POST } = await import("@/app/api/mood-entries/restore/route");
    const undo = await call(POST, "POST", "/api/mood-entries/restore", {
      ids: [first.data.id],
    });
    expect(undo.status).toBe(200);
    expect(await mood.shown()).toBe(2);
    // Two live entries on one instant stay refused.
    expect((await mood.add(1)).status).toBe(409);
  });
});

describe("a blood pressure corrected on one half", () => {
  const T = at(3);
  const LATER = at(3, 12);

  async function reading(measuredAt = T) {
    const { POST } = await import("@/app/api/measurements/route");
    const made = await call(POST, "POST", "/api/measurements", [
      { type: "BLOOD_PRESSURE_SYS", value: 128, measuredAt },
      { type: "BLOOD_PRESSURE_DIA", value: 82, measuredAt },
      { type: "PULSE", value: 64, measuredAt },
    ]);
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    return rows();
  }
  const rows = () =>
    db().measurement.findMany({
      where: { userId: USER, deletedAt: null },
      orderBy: [{ measuredAt: "asc" }, { type: "asc" }],
      select: {
        id: true,
        type: true,
        value: true,
        measuredAt: true,
        syncVersion: true,
      },
    });
  const idOf = (all: Awaited<ReturnType<typeof rows>>, type: string) =>
    all.find((r) => r.type === type)!.id;
  async function put(id: string, body: unknown) {
    const { PUT } = await import("@/app/api/measurements/[id]/route");
    return call(PUT, "PUT", `/api/measurements/${id}`, body, { id });
  }

  it.each(["BLOOD_PRESSURE_SYS", "BLOOD_PRESSURE_DIA"])(
    "moves whole when the time of %s changes",
    async (type) => {
      const before = await reading();
      const res = await put(idOf(before, type), { measuredAt: LATER });
      expect(res.status).toBe(200);
      const after = await rows();
      expect(after).toHaveLength(3);
      for (const row of after) {
        expect(row.measuredAt.toISOString()).toBe(LATER);
        // A paired phone learns about every row that moved.
        const was = before.find((r) => r.id === row.id)!;
        expect(row.syncVersion).toBeGreaterThan(was.syncVersion);
        expect(row.value).toBe(was.value);
      }
      // And it is still deleted as one.
      const { DELETE } = await import("@/app/api/measurements/[id]/route");
      const id = idOf(after, "BLOOD_PRESSURE_SYS");
      await call(DELETE, "DELETE", `/api/measurements/${id}`, undefined, {
        id,
      });
      expect(await rows()).toHaveLength(0);
    },
  );

  it("is one reading after both halves were corrected at the same time", async () => {
    const before = await reading();
    const answers = await Promise.all([
      put(idOf(before, "BLOOD_PRESSURE_SYS"), {
        measuredAt: LATER,
        value: 131,
      }),
      put(idOf(before, "BLOOD_PRESSURE_DIA"), { measuredAt: LATER, value: 85 }),
    ]);
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    const after = await rows();
    expect(new Set(after.map((r) => r.measuredAt.toISOString()))).toEqual(
      new Set([LATER]),
    );
    expect(after.map((r) => r.value).sort()).toEqual([131, 64, 85].sort());
  });

  it("leaves the reading where it was when another one holds the new time", async () => {
    const mine = await reading();
    await reading(LATER);
    const res = await put(idOf(mine, "BLOOD_PRESSURE_SYS"), {
      measuredAt: LATER,
    });
    expect(res.status).toBe(409);
    const after = await rows();
    expect(after.filter((r) => r.measuredAt.toISOString() === T)).toHaveLength(
      3,
    );
  });

  it("moves nothing when only the other half is held there", async () => {
    const mine = await reading();
    await db().measurement.create({
      data: {
        userId: USER,
        type: "BLOOD_PRESSURE_DIA",
        value: 79,
        unit: "mmHg",
        source: "MANUAL",
        measuredAt: new Date(LATER),
      },
    });
    const before = await rows();
    const { PUT } = await import("@/app/api/measurements/[id]/route");
    const id = idOf(mine, "BLOOD_PRESSURE_SYS");
    const res = await PUT(
      new NextRequest(`http://localhost/api/measurements/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ measuredAt: LATER, value: 140 }),
      }),
      { params: Promise.resolve({ id }) },
    );
    expect(res.status).toBe(409);
    expect((await res.json()).meta.errorCode).toBe(
      "measurement.duplicate_timestamp",
    );
    expect(await rows()).toEqual(before);
  });

  it("moves onto the time of a deleted reading, which still comes back whole", async () => {
    const other = await reading(LATER);
    const id = idOf(other, "BLOOD_PRESSURE_SYS");
    const { DELETE } = await import("@/app/api/measurements/[id]/route");
    await call(DELETE, "DELETE", `/api/measurements/${id}`, undefined, { id });
    const mine = await reading();
    expect(
      (await put(idOf(mine, "BLOOD_PRESSURE_DIA"), { measuredAt: LATER }))
        .status,
    ).toBe(200);
    expect(await rows()).toHaveLength(3);
    const { POST } = await import("@/app/api/measurements/restore/route");
    await call(POST, "POST", "/api/measurements/restore", { ids: [id] });
    expect(await rows()).toHaveLength(6);
  });

  it.each([
    ["BLOOD_PRESSURE_SYS", "BLOOD_PRESSURE_DIA"],
    ["BLOOD_PRESSURE_DIA", "PULSE"],
  ])(
    "moves %s onto a time where only a deleted %s lies",
    async (type, deleted) => {
      const mine = await reading();
      const gone = await db().measurement.create({
        data: {
          userId: USER,
          type: deleted as "PULSE",
          value: 79,
          unit: deleted === "PULSE" ? "bpm" : "mmHg",
          source: "MANUAL",
          measuredAt: new Date(LATER),
          deletedAt: new Date(),
        },
      });
      const res = await put(idOf(mine, type), { measuredAt: LATER });
      expect(res.status).toBe(200);
      expect((await rows()).map((r) => r.measuredAt.toISOString())).toEqual([
        LATER,
        LATER,
        LATER,
      ]);
      const kept = await db().measurement.findUniqueOrThrow({
        where: { id: gone.id },
      });
      expect(kept.value).toBe(79);
      expect(kept.deletedAt).not.toBeNull();
    },
  );

  it("moves nothing else: a value alone, a pulse alone, another source", async () => {
    const before = await reading();
    await db().measurement.create({
      data: {
        userId: USER,
        type: "BLOOD_PRESSURE_DIA",
        value: 90,
        unit: "mmHg",
        source: "WITHINGS",
        measuredAt: new Date(T),
      },
    });
    await put(idOf(before, "BLOOD_PRESSURE_SYS"), { value: 127 });
    await put(idOf(before, "PULSE"), { measuredAt: LATER });
    expect((await rows()).map((r) => r.measuredAt.toISOString())).toEqual([
      T,
      T,
      T,
      LATER,
    ]);
    await put(idOf(before, "BLOOD_PRESSURE_SYS"), { measuredAt: LATER });
    const stay = (await rows()).filter((r) => r.measuredAt.toISOString() === T);
    expect(stay.map((r) => r.value)).toEqual([90]);
  });
});

describe("the start of a cycle", () => {
  const logDay = async (date: string, body: Record<string, unknown>) => {
    const { POST } = await import("@/app/api/cycle/day-logs/route");
    const res = await call(POST, "POST", "/api/cycle/day-logs", {
      date,
      loggedAt: `${date}T08:00:00.000Z`,
      ...body,
    });
    expect(res.status).toBeLessThan(300);
  };
  const tap = async (date: string, action = "start") => {
    const { POST } = await import("@/app/api/cycle/period/route");
    const res = await call(POST, "POST", "/api/cycle/period", {
      action,
      date,
      loggedAt: `${date}T08:00:00.000Z`,
    });
    expect(res.status).toBe(200);
    return res.data;
  };
  const dayId = async (date: string) =>
    (
      await db().cycleDayLog.findFirstOrThrow({
        where: { userId: USER, date, deletedAt: null },
      })
    ).id;
  const deleteDay = async (date: string) => {
    const { DELETE } = await import("@/app/api/cycle/day-logs/[id]/route");
    const id = await dayId(date);
    const res = await call(
      DELETE,
      "DELETE",
      `/api/cycle/day-logs/${id}`,
      undefined,
      { id },
    );
    expect(res.status).toBe(204);
  };
  const cycles = async () =>
    (
      await db().menstrualCycle.findMany({
        where: { userId: USER, deletedAt: null },
        orderBy: { startDate: "asc" },
      })
    ).map((c) => `${c.startDate}..${c.endDate ?? ""}`);

  /** Every bleeding day belongs to the cycle that holds its date. */
  const attributed = async () => {
    const all = await db().menstrualCycle.findMany({
      where: { userId: USER, deletedAt: null },
      orderBy: { startDate: "desc" },
    });
    const days = await db().cycleDayLog.findMany({
      where: { userId: USER, deletedAt: null },
    });
    for (const day of days) {
      const owner = all.find((c) => c.startDate <= day.date);
      expect(day.cycleId, day.date).toBe(owner?.id ?? null);
    }
  };

  it("passes to the next bleeding day when the first was a slip", async () => {
    await logDay("2026-08-01", { flow: "HEAVY" });
    for (const d of ["2026-09-01", "2026-09-02", "2026-09-03"])
      await logDay(d, { flow: "HEAVY" });
    await tap("2026-09-05", "end");
    await deleteDay("2026-09-01");
    expect(await cycles()).toEqual(["2026-08-01..2026-09-01", "2026-09-02.."]);
    await attributed();
    const now = await db().menstrualCycle.findFirstOrThrow({
      where: { userId: USER, startDate: "2026-09-02" },
    });
    expect(now.periodEndDate).toBe("2026-09-05");
  });

  it("passes on too when the flow of that day is cleared", async () => {
    await logDay("2026-09-01", { flow: "HEAVY", note: "Cramps" });
    await logDay("2026-09-02", { flow: "SPOTTING" });
    await logDay("2026-09-03", { flow: "LIGHT" });
    const { PATCH } = await import("@/app/api/cycle/day-logs/[id]/route");
    const id = await dayId("2026-09-01");
    await call(
      PATCH,
      "PATCH",
      `/api/cycle/day-logs/${id}`,
      { flow: null },
      { id },
    );
    expect(await cycles()).toEqual(["2026-09-03.."]);
    await attributed();
  });

  it("goes when no day of the period is left", async () => {
    await logDay("2026-08-01", { flow: "HEAVY" });
    for (const d of ["2026-09-01", "2026-09-02"])
      await logDay(d, { flow: "HEAVY" });
    await deleteDay("2026-09-01");
    await deleteDay("2026-09-02");
    expect(await cycles()).toEqual(["2026-08-01.."]);
  });

  it("is not put back by the days when the person deletes the cycle itself", async () => {
    await logDay("2026-09-01", { flow: "HEAVY" });
    await logDay("2026-09-02", { flow: "HEAVY" });
    const row = await db().menstrualCycle.findFirstOrThrow({
      where: { userId: USER },
    });
    const { DELETE } = await import("@/app/api/cycle/cycles/[id]/route");
    await call(DELETE, "DELETE", `/api/cycle/cycles/${row.id}`, undefined, {
      id: row.id,
    });
    expect(await cycles()).toEqual([]);
    await deleteDay("2026-09-01");
    expect(await cycles()).toEqual([]);
  });

  it.each([
    ["2026-09-01", "2026-09-03"],
    ["2026-09-03", "2026-09-01"],
  ])(
    "is the earlier day when %s and then %s are tapped",
    async (first, second) => {
      await tap("2026-08-01");
      await tap(first);
      const answer = await tap(second);
      expect(await cycles()).toEqual([
        "2026-08-01..2026-08-31",
        "2026-09-01..",
      ]);
      expect(answer.cycle.startDate).toBe("2026-09-01");
      expect(answer.absorbed.startDate).toBe("2026-09-03");
      // Both days stand with what the taps entered.
      expect(answer.dayLog).toMatchObject({ date: second, flow: "MEDIUM" });
      await attributed();
      // The early tap was the mistake: taking it back leaves the other start.
      await deleteDay("2026-09-01");
      expect(await cycles()).toEqual([
        "2026-08-01..2026-09-02",
        "2026-09-03..",
      ]);
    },
  );

  it("stays two starts when they are at least ten days apart", async () => {
    await tap("2026-09-01");
    const answer = await tap("2026-09-11");
    expect(answer.absorbed).toBeNull();
    expect(await cycles()).toEqual(["2026-09-01..2026-09-10", "2026-09-11.."]);
  });
});
