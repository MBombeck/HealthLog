/**
 * Questions for a planned visit against real Postgres, through the real
 * routes: request in, stored, read back, backed up and restored, printed.
 *
 * What only a real database can answer:
 *
 *   - migration 0723's table exists and holds ciphertext, not the words;
 *   - two devices change different questions, or different fields of one, and
 *     both changes stay; the cap of 50 holds when two devices add at once;
 *   - a stale whole list is refused and writes nothing of the edit;
 *   - the list is writable while the visit is PLANNED and stays afterwards;
 *   - the report prints the open questions of the visit on the window's last
 *     day and of no other visit, only when the leaf was chosen;
 *   - the backup carries text, done flag and order, and a file without the
 *     field still restores.
 *
 * Mutation checks (each run, each seen red) are listed in the pull request.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import {
  DELETE as deleteEncounter,
  GET as getEncounter,
  PATCH as patchEncounter,
} from "@/app/api/encounters/[id]/route";
import { POST as restoreEncounter } from "@/app/api/encounters/[id]/restore/route";
import {
  DELETE as deleteQuestion,
  PATCH as patchQuestion,
} from "@/app/api/encounters/[id]/questions/[questionId]/route";
import { POST as addQuestion } from "@/app/api/encounters/[id]/questions/route";
import { GET as listProcedures } from "@/app/api/encounters/procedures/route";
import {
  GET as listEncounters,
  POST as createEncounter,
} from "@/app/api/encounters/route";
import { POST as exportRecord } from "@/app/api/export/health-record/route";
import { decryptFromBytes, encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import { collectDoctorReportData } from "@/lib/doctor-report-data";
import {
  buildVisitsBackupSection,
  restoreVisitsData,
} from "@/lib/export/visits-backup";
import type { RestoreSkipLog } from "@/lib/export/restore-skips";
import { selectionFromLeaves } from "@/lib/report-selection/selection";
import { startOfLocalDayKey } from "@/lib/tz/local-day";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { backupPayloadSchema } from "@/lib/validations/backup";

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

const OWNER_ID = "questions-owner";
const STRANGER_ID = "questions-stranger";
const TZ = "Europe/Berlin";
const DAY = 24 * 60 * 60 * 1000;

const EVENING = "Can I take the tablet in the evening?";
const BLOOD = "Is a new blood test needed?";
const PLANE = "Can I travel by plane?";

interface Question {
  id: string;
  text: string;
  done: boolean;
}
interface List {
  questions: Question[];
  questionsRevision: string;
}
interface Visit extends List {
  id: string;
  status: string;
}

function request(method: string, path: string, body?: unknown, key?: string) {
  return new Request(`http://localhost${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(key ? { "idempotency-key": key } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }) as never;
}

const at = (params: Record<string, string>) =>
  ({ params: Promise.resolve(params) }) as never;

async function data<T>(res: Response, status = 200): Promise<T> {
  const body = (await res.json()) as { data: T; error: string | null };
  expect(res.status, JSON.stringify(body)).toBe(status);
  return body.data;
}

async function refusal(res: Response, status: number, code: string) {
  const body = (await res.json()) as { meta?: { errorCode?: string } };
  expect(res.status, JSON.stringify(body)).toBe(status);
  expect(body.meta?.errorCode).toBe(code);
}

const add = (id: string, body: unknown, key?: string) =>
  addQuestion(
    request("POST", `/api/encounters/${id}/questions`, body, key),
    at({ id }),
  );
const change = (id: string, questionId: string, body: unknown) =>
  patchQuestion(
    request("PATCH", `/api/encounters/${id}/questions/${questionId}`, body),
    at({ id, questionId }),
  );
const drop = (id: string, questionId: string) =>
  deleteQuestion(
    request("DELETE", `/api/encounters/${id}/questions/${questionId}`),
    at({ id, questionId }),
  );
const patch = (id: string, body: unknown) =>
  patchEncounter(request("PATCH", `/api/encounters/${id}`, body), at({ id }));
const read = async (id: string) =>
  data<Visit>(
    await getEncounter(request("GET", `/api/encounters/${id}`), at({ id })),
  );
const texts = (list: List) => list.questions.map((q) => q.text);

async function plan(
  body: Record<string, unknown> = {},
  questions: string[] = [],
): Promise<Visit> {
  const visit = await data<Visit>(
    await createEncounter(
      request("POST", "/api/encounters", {
        occurredAt: new Date(Date.now() + 7 * DAY).toISOString(),
        status: "PLANNED",
        kind: "SPECIALIST",
        reason: "Annual check",
        ...body,
      }),
    ),
    201,
  );
  for (const text of questions) await data(await add(visit.id, { text }), 201);
  return questions.length > 0 ? read(visit.id) : visit;
}

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
  const prisma = getPrismaClient();
  for (const id of [OWNER_ID, STRANGER_ID]) {
    await prisma.user.create({
      data: {
        id,
        username: id,
        email: `${id}@example.test`,
        timezone: TZ,
        locale: "en",
      },
    });
  }
  const session = await prisma.session.create({
    data: {
      userId: OWNER_ID,
      expiresAt: new Date(Date.now() + 7 * DAY),
      mfaVerifiedAt: new Date(),
    },
  });
  cookieJar.set("healthlog_session", session.id);
});

describe("one question at a time", () => {
  it("stores ciphertext and reads the list back in order", async () => {
    const visit = await plan();
    expect(visit.questions).toEqual([]);
    const first = await data<List & { question: Question }>(
      await add(visit.id, { text: `  ${EVENING}\n` }),
      201,
    );
    expect(first.question).toMatchObject({ text: EVENING, done: false });
    const second = await data<List>(
      await add(visit.id, { text: BLOOD, done: true, index: 0 }),
      201,
    );
    expect(texts(second)).toEqual([BLOOD, EVENING]);
    expect(second.questionsRevision).not.toBe(first.questionsRevision);

    const rows = await getPrismaClient().encounterQuestion.findMany({
      orderBy: { position: "asc" },
    });
    expect(rows.map((r) => r.position)).toEqual([0, 1]);
    expect(Buffer.from(rows[1].textEncrypted).toString("utf8")).not.toContain(
      "tablet",
    );
    expect(decryptFromBytes(rows[1].textEncrypted)).toBe(EVENING);

    const detail = await read(visit.id);
    expect(detail.questions).toEqual(second.questions);
    expect(detail.questionsRevision).toBe(second.questionsRevision);
    const list = await data<{ upcoming: Visit[] }>(
      await listEncounters(request("GET", "/api/encounters")),
    );
    expect(list.upcoming[0].questions).toEqual(second.questions);
  });

  it("files ids, a count and field names in the audit trail, never the words", async () => {
    const visit = await plan({}, [EVENING, BLOOD]);
    const [a, b] = visit.questions;
    await data(await change(visit.id, a.id, { text: PLANE, done: true }));
    await data(await drop(visit.id, b.id));
    await data(await drop(visit.id, b.id));
    await data(await patch(visit.id, { questions: [] }));
    const rows = await getPrismaClient().auditLog.findMany({
      where: { action: { startsWith: "encounter." } },
      orderBy: { createdAt: "asc" },
    });
    // The repeated delete removed nothing and files nothing.
    expect(rows.map((row) => row.action)).toEqual([
      "encounter.visit.create",
      ...Array<string>(4).fill("encounter.questions.update"),
      "encounter.visit.update",
    ]);
    const filed = JSON.stringify(rows);
    for (const text of [EVENING, BLOOD, PLANE])
      expect(filed).not.toContain(text);
    expect(filed).toContain(a.id);
  });

  it("keeps both changes when two devices edit different rows, or different fields of one", async () => {
    const visit = await plan({}, [EVENING, BLOOD]);
    const [a, b] = visit.questions;
    await Promise.all([
      change(visit.id, a.id, { done: true }),
      change(visit.id, b.id, { text: PLANE }),
      change(visit.id, a.id, { text: "In the evening or the morning?" }),
      add(visit.id, { text: BLOOD }),
    ]);
    const after = await read(visit.id);
    expect(after.questions.map(({ text, done }) => [text, done])).toEqual([
      ["In the evening or the morning?", true],
      [PLANE, false],
      [BLOOD, false],
    ]);
  });

  it("moves one row and leaves the others in their order", async () => {
    const visit = await plan({}, [EVENING, BLOOD, PLANE]);
    const moved = await data<List>(
      await change(visit.id, visit.questions[2].id, { index: 0 }),
    );
    expect(texts(moved)).toEqual([PLANE, EVENING, BLOOD]);
    const past = await data<List>(
      await change(visit.id, visit.questions[2].id, { index: 49 }),
    );
    expect(texts(past)).toEqual([EVENING, BLOOD, PLANE]);
  });

  it("holds the cap of 50 when two devices add the last ones at once", async () => {
    const visit = await plan();
    await getPrismaClient().encounterQuestion.createMany({
      data: Array.from({ length: 49 }, (_, position) => ({
        userId: OWNER_ID,
        encounterId: visit.id,
        textEncrypted: encryptToBytes(`Question ${position}`),
        position,
      })),
    });
    const answers = await Promise.all([
      add(visit.id, { text: EVENING }),
      add(visit.id, { text: BLOOD }),
    ]);
    expect(answers.map((r) => r.status).sort()).toEqual([201, 422]);
    await refusal(
      answers.find((r) => r.status === 422)!,
      422,
      "encounter.questions-limit",
    );
    expect((await read(visit.id)).questions).toHaveLength(50);
  });

  it("files one question for a repeated Idempotency-Key", async () => {
    const visit = await plan();
    const key = "7a0c7c1e-0d5b-4a55-9e0b-5a3d1d5b9f10";
    const first = await data<{ question: Question }>(
      await add(visit.id, { text: EVENING }, key),
      201,
    );
    const again = await data<{ question: Question }>(
      await add(visit.id, { text: EVENING }, key),
      201,
    );
    expect(again.question.id).toBe(first.question.id);
    expect((await read(visit.id)).questions).toHaveLength(1);
  });

  it("removes for good, and a repeat is no error", async () => {
    const visit = await plan({}, [EVENING, BLOOD]);
    const gone = visit.questions[0].id;
    const after = await data<List>(await drop(visit.id, gone));
    expect(texts(after)).toEqual([BLOOD]);
    expect(await data<List>(await drop(visit.id, gone))).toEqual(after);
    await refusal(
      await change(visit.id, gone, { done: true }),
      404,
      "encounter.question-not-found",
    );
  });

  it("refuses an empty, an overlong and an unknown field", async () => {
    const visit = await plan();
    for (const body of [
      { text: "   " },
      { text: "x".repeat(501) },
      { text: EVENING, order: 1 },
      { text: EVENING, index: -1 },
    ]) {
      await refusal(await add(visit.id, body), 422, "encounter.invalid");
    }
    await data(await add(visit.id, { text: ` ${"x".repeat(500)} ` }), 201);
  });

  it("answers 404 for a stranger's visit and for a deleted one", async () => {
    const stranger = await getPrismaClient().encounter.create({
      data: {
        userId: STRANGER_ID,
        occurredAt: new Date(Date.now() + DAY),
        status: "PLANNED",
        questions: {
          create: {
            userId: STRANGER_ID,
            textEncrypted: encryptToBytes(BLOOD),
            position: 0,
          },
        },
      },
      include: { questions: true },
    });
    const theirs = stranger.questions[0].id;
    // The visit routes' own 404, which carries the status' generic code.
    const unknown = "http.not_found";
    await refusal(await add(stranger.id, { text: EVENING }), 404, unknown);
    await refusal(
      await change(stranger.id, theirs, { done: true }),
      404,
      unknown,
    );
    await refusal(await drop(stranger.id, theirs), 404, unknown);
    // Their question under the caller's own visit is no question of it.
    const mine = await plan();
    await refusal(
      await change(mine.id, theirs, { done: true }),
      404,
      "encounter.question-not-found",
    );
    await data(await drop(mine.id, theirs));
    expect(await getPrismaClient().encounterQuestion.count()).toBe(1);

    await deleteEncounter(
      request("DELETE", `/api/encounters/${mine.id}`),
      at({ id: mine.id }),
    );
    await refusal(await add(mine.id, { text: EVENING }), 404, unknown);
  });
});

describe("the whole list on the visit edit", () => {
  it("replaces in order, keeps rows by id and by text, drops the rest", async () => {
    const visit = await plan({}, [EVENING, BLOOD, PLANE]);
    const [evening, blood] = visit.questions;
    const after = await data<Visit>(
      await patch(visit.id, {
        reason: "Follow-up",
        questionsRevision: visit.questionsRevision,
        questions: [
          { text: BLOOD, done: true },
          { id: evening.id, text: "Morning or evening?", done: false },
          { id: "cm0unknown000000000000000", text: "New one", done: false },
        ],
      }),
    );
    expect(after.questions.map(({ text, done }) => [text, done])).toEqual([
      [BLOOD, true],
      ["Morning or evening?", false],
      ["New one", false],
    ]);
    expect(after.questions[0].id).toBe(blood.id);
    expect(after.questions[1].id).toBe(evening.id);
    expect(after.questions[2].id).not.toBe("cm0unknown000000000000000");
    expect(await getPrismaClient().encounterQuestion.count()).toBe(3);
  });

  it("refuses a stale list and writes nothing of the edit", async () => {
    const visit = await plan({}, [EVENING]);
    // The other device adds one after this one loaded the visit.
    await data(await add(visit.id, { text: BLOOD }), 201);
    await refusal(
      await patch(visit.id, {
        reason: "Changed",
        questions: [{ text: PLANE, done: false }],
        questionsRevision: visit.questionsRevision,
      }),
      409,
      "encounter.questions-changed",
    );
    const after = (await read(visit.id)) as Visit & { reason: string };
    expect(after.reason).toBe("Annual check");
    expect(texts(after)).toEqual([EVENING, BLOOD]);
  });

  it("writes no question when another field of the edit is refused", async () => {
    const visit = await plan({}, [EVENING]);
    await refusal(
      await patch(visit.id, { questions: [], practitionerId: "nobody" }),
      404,
      "encounter.practitioner-not-found",
    );
    expect(texts(await read(visit.id))).toEqual([EVENING]);
  });

  it("leaves the list alone when the edit does not name it", async () => {
    const visit = await plan({}, [EVENING]);
    const after = await data<Visit>(
      await patch(visit.id, { reason: "Follow-up" }),
    );
    expect(texts(after)).toEqual([EVENING]);
    expect(
      texts(await data<Visit>(await patch(visit.id, { questions: [] }))),
    ).toEqual([]);
  });

  it("refuses null, 51 entries, one id twice and a revision on its own", async () => {
    const visit = await plan({}, [EVENING]);
    const id = visit.questions[0].id;
    for (const body of [
      { questions: null },
      {
        questions: Array.from({ length: 51 }, (_, i) => ({
          text: `Question ${i}`,
          done: false,
        })),
      },
      {
        questions: [
          { id, text: EVENING, done: false },
          { id, text: BLOOD, done: false },
        ],
      },
      { questionsRevision: visit.questionsRevision },
    ]) {
      await refusal(await patch(visit.id, body), 422, "encounter.invalid");
    }
  });

  it("takes fifty questions of 500 characters", async () => {
    const visit = await plan();
    const after = await data<Visit>(
      await patch(visit.id, {
        questions: Array.from({ length: 50 }, (_, i) => ({
          text: `${String(i).padStart(3, "0")}${"ü".repeat(497)}`,
          done: false,
        })),
      }),
    );
    expect(after.questions).toHaveLength(50);
  });
});

describe("writable while planned, kept afterwards", () => {
  it("ticks off and marks done in one edit, then stands still", async () => {
    const visit = await plan({}, [EVENING, BLOOD]);
    const done = await data<Visit>(
      await patch(visit.id, {
        status: "DONE",
        questions: visit.questions.map((q) => ({ ...q, done: true })),
        questionsRevision: visit.questionsRevision,
      }),
    );
    expect(done.questions.map((q) => q.done)).toEqual([true, true]);

    const locked = "encounter.questions-locked";
    const [q] = done.questions;
    await refusal(await add(visit.id, { text: PLANE }), 409, locked);
    await refusal(await change(visit.id, q.id, { done: false }), 409, locked);
    await refusal(await drop(visit.id, q.id), 409, locked);
    await refusal(await patch(visit.id, { questions: [] }), 409, locked);
    // A form that always sends everything is not refused for it.
    const same = await data<Visit>(
      await patch(visit.id, {
        reason: "Follow-up",
        questions: done.questions,
        questionsRevision: done.questionsRevision,
      }),
    );
    expect(same.questions).toEqual(done.questions);
  });

  it("comes back with a restored visit and stays off the procedure history", async () => {
    const visit = await plan({}, [EVENING]);
    const arg = () => at({ id: visit.id });
    await deleteEncounter(
      request("DELETE", `/api/encounters/${visit.id}`),
      arg(),
    );
    const restored = await data<Visit>(
      await restoreEncounter(
        request("POST", `/api/encounters/${visit.id}/restore`, {}),
        arg(),
      ),
    );
    expect(texts(restored)).toEqual([EVENING]);

    await data(
      await patch(visit.id, {
        occurredAt: new Date(Date.now() - DAY).toISOString(),
        status: "DONE",
        kind: "PROCEDURE",
      }),
    );
    const history = await data<{ procedures: Visit[] }>(
      await listProcedures(request("GET", "/api/encounters/procedures")),
    );
    expect(history.procedures).toHaveLength(1);
    expect(history.procedures[0]).not.toHaveProperty("questions");
  });
});

describe("the doctor report", () => {
  const dayEnd = (key: string) =>
    new Date(startOfLocalDayKey(shiftDateKey(key, 1), TZ).getTime() - 1);

  /** A planned visit at 09:30 local time `days` from today. */
  async function planOn(days: number, questions: string[], done?: string) {
    const key = shiftDateKey(userDayKey(new Date(), TZ), days);
    const nine = startOfLocalDayKey(key, TZ).getTime() + 9.5 * 60 * 60 * 1000;
    const visit = await plan(
      { occurredAt: new Date(nine).toISOString() },
      questions,
    );
    const ticked = visit.questions.find((q) => q.text === done);
    if (ticked) await data(await change(visit.id, ticked.id, { done: true }));
    return { key, visit };
  }

  const report = (key: string, leaves: string[] = ["VISIT_QUESTIONS"]) =>
    collectDoctorReportData(
      OWNER_ID,
      {
        start: startOfLocalDayKey(shiftDateKey(key, -90), TZ),
        end: dayEnd(key),
        days: 90,
      },
      selectionFromLeaves(leaves as never),
    );

  it("carries the open questions of the visit on the last day, and of no other", async () => {
    await planOn(3, ["For another doctor"]);
    const { key } = await planOn(7, [EVENING, BLOOD], BLOOD);
    const collected = await report(key);
    expect(collected.visitQuestions).toHaveLength(1);
    expect(collected.visitQuestions?.[0].questions).toEqual([EVENING]);
    // The visit on day 3 lies inside the window and is not this report's.
    expect(JSON.stringify(collected)).not.toContain("For another doctor");
    // Nobody chose the leaf: a saved selection never starts to carry them.
    expect((await report(key, ["VISITS"])).visitQuestions).toBeNull();
    expect(
      (await report(shiftDateKey(key, 1))).visitQuestions ?? null,
    ).toBeNull();
  });

  it("carries nothing for a day that has passed or a visit no longer planned", async () => {
    const { key, visit } = await planOn(-2, [EVENING]);
    expect((await report(key)).visitQuestions).toBeNull();
    const next = await planOn(2, [BLOOD]);
    await data(await patch(next.visit.id, { status: "CANCELLED" }));
    expect((await report(next.key)).visitQuestions).toBeNull();
    expect(visit.questions).toHaveLength(1);
  });

  it("rides the export: first section of the FHIR document, text only", async () => {
    const { key } = await planOn(7, [EVENING, "5 < 6 & more?"]);
    const res = await exportRecord(
      request("POST", "/api/export/health-record", {
        format: "fhir",
        range: {
          startDate: startOfLocalDayKey(
            shiftDateKey(key, -90),
            TZ,
          ).toISOString(),
          endDate: dayEnd(key).toISOString(),
        },
        selection: { v: 2, leaves: ["PATIENT_IDENTITY", "VISIT_QUESTIONS"] },
      }),
    );
    expect(res.status).toBe(200);
    const bundle = (await res.json()) as {
      entry: Array<{
        resource: {
          resourceType: string;
          section?: Array<{ title: string; text?: { div: string } }>;
        };
      }>;
    };
    const composition = bundle.entry[0].resource;
    expect(composition.section?.[0].title).toBe("Questions for the visit");
    expect(composition.section?.[0]).not.toHaveProperty("entry");
    expect(composition.section?.[0].text?.div).toContain(EVENING);
    expect(composition.section?.[0].text?.div).toContain("5 &lt; 6 &amp; more");
    expect(
      bundle.entry.some((e) =>
        ["Appointment", "Encounter", "Questionnaire"].includes(
          e.resource.resourceType,
        ),
      ),
    ).toBe(false);
  });
});

describe("backup and restore", () => {
  it.each(["portable-export", "disaster-recovery"] as const)(
    "brings text, done flag and order back from a %s file",
    async (purpose) => {
      const prisma = getPrismaClient();
      const visit = await plan({}, [EVENING, BLOOD, PLANE]);
      await data(await change(visit.id, visit.questions[1].id, { done: true }));
      await data(await change(visit.id, visit.questions[2].id, { index: 0 }));
      const before = await read(visit.id);

      const section = await buildVisitsBackupSection(prisma, OWNER_ID, {
        purpose,
      });
      const file = JSON.stringify(section);
      expect(file.includes(EVENING)).toBe(purpose === "portable-export");
      const parsed = backupPayloadSchema.parse({
        exportedAt: new Date().toISOString(),
        userId: OWNER_ID,
        ...JSON.parse(file),
      });

      await prisma.encounter.deleteMany({ where: { userId: OWNER_ID } });
      expect(await prisma.encounterQuestion.count()).toBe(0);
      await prisma.$transaction((tx) =>
        restoreVisitsData(tx, OWNER_ID, parsed, []),
      );
      const after = await read(visit.id);
      expect(after.questions).toEqual(before.questions);
      expect(after.questionsRevision).toBe(before.questionsRevision);
    },
  );

  it("restores a file written before the questions existed", async () => {
    const prisma = getPrismaClient();
    const visit = await plan({}, [EVENING]);
    const section = await buildVisitsBackupSection(prisma, OWNER_ID);
    const parsed = backupPayloadSchema.parse({
      exportedAt: new Date().toISOString(),
      userId: OWNER_ID,
      ...JSON.parse(JSON.stringify(section)),
      encounters: section.encounters.map((entry) => ({
        ...entry,
        questions: undefined,
      })),
    });
    await prisma.$transaction((tx) =>
      restoreVisitsData(tx, OWNER_ID, parsed, []),
    );
    expect((await read(visit.id)).questions).toEqual([]);
  });

  it("names a sealed question this host cannot open and restores the rest", async () => {
    const prisma = getPrismaClient();
    const visit = await plan({}, [EVENING, BLOOD]);
    const section = await buildVisitsBackupSection(prisma, OWNER_ID, {
      purpose: "disaster-recovery",
    });
    const entry = section.encounters[0].questions[0];
    entry.textEncrypted = Buffer.from(`gone.${"A".repeat(64)}`).toString(
      "base64",
    );
    const parsed = backupPayloadSchema.parse({
      exportedAt: new Date().toISOString(),
      userId: OWNER_ID,
      ...JSON.parse(JSON.stringify(section)),
    });
    const skips: RestoreSkipLog = [];
    await prisma.$transaction((tx) =>
      restoreVisitsData(tx, OWNER_ID, parsed, skips),
    );
    expect(texts(await read(visit.id))).toEqual([BLOOD]);
    expect(skips.map((s) => s.key)).toEqual([
      `encounters.${visit.id}.questions.${entry.id}.textEncrypted`,
    ]);
  });
});
