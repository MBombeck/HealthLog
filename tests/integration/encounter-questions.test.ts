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
 *   - a question sent again under its own id is stored once, however late, and
 *     one deleted since stays deleted;
 *   - an edit of a visit and every write that reaches the visit from its
 *     reminder's side take turns instead of waiting for each other;
 *   - the report prints the open questions of the visit it names, of no other
 *     and of none when it names none, only when the leaf was chosen; a share
 *     link the same;
 *   - the backup carries text, done flag and order, and a file without the
 *     field still restores.
 *
 * Mutation checks (each run, each seen red) are listed in the pull request.
 */
import { NextRequest } from "next/server";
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
import { DELETE as deleteReminder } from "@/app/api/measurement-reminders/[id]/route";
import { POST as exportRecord } from "@/app/api/export/health-record/route";
import { GET as readPresence } from "@/app/api/insights/presence/route";
import { POST as createShareLink } from "@/app/api/share-links/route";
import { decryptFromBytes, encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import { resolveShareToken } from "@/lib/clinician-share/resolve-share-token";
import { loadShareViewData } from "@/lib/clinician-share/share-view-data";
import { collectDoctorReportData } from "@/lib/doctor-report-data";
import {
  buildVisitsBackupSection,
  restoreVisitsData,
} from "@/lib/export/visits-backup";
import { eraseAccount } from "@/lib/account-deletion/lifecycle";
import { lockAccountReadings } from "@/lib/export/restore-lock";
import { restoreRemindersData } from "@/lib/export/reminders-backup";
import { purgeSoftDeletedTable } from "@/lib/jobs/soft-delete-retention";
import type { RestoreSkipLog } from "@/lib/export/restore-skips";
import { selectionFromLeaves } from "@/lib/report-selection/selection";
import { startOfLocalDayKey } from "@/lib/tz/local-day";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { backupPayloadSchema } from "@/lib/validations/backup";

import { contractExample } from "./contract-example";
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
    const { questionsRevision } = await read(visit.id);
    await data(await patch(visit.id, { questions: [], questionsRevision }));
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

  it("files one question for a repeated externalId, long after the key expired", async () => {
    const visit = await plan();
    const body = { text: EVENING, externalId: "app-question-1" };
    const first = await data<{ question: Question }>(
      await add(visit.id, body, "key-of-the-first-try"),
      201,
    );
    // The answer got lost, and the cached one is swept after a day.
    await getPrismaClient().idempotencyKey.deleteMany();
    // Meanwhile the other device ticks it off, rewords it and adds one.
    await data(
      await change(visit.id, first.question.id, { text: PLANE, done: true }),
    );
    await data(await add(visit.id, { text: BLOOD }), 201);
    const again = await data<List & { question: Question }>(
      await add(visit.id, body, "key-of-the-first-try"),
    );
    // The stored question as it stands now, and the list as it stands now.
    expect(again.question).toEqual({
      id: first.question.id,
      text: PLANE,
      done: true,
    });
    expect(texts(again)).toEqual([PLANE, BLOOD]);

    // Two sends at once, under different keys or none.
    const twice = { text: BLOOD, externalId: "app-question-2" };
    const answers = await Promise.all([
      add(visit.id, twice, "first-of-two-keys"),
      add(visit.id, twice, "second-of-two-keys"),
      add(visit.id, twice),
    ]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect((await read(visit.id)).questions).toHaveLength(3);
    // One audit row per question written, none for a repeat.
    expect(
      await getPrismaClient().auditLog.count({
        where: { action: "encounter.questions.update" },
      }),
    ).toBe(4);

    // The same id at another visit is another question.
    const other = await plan();
    await data(await add(other.id, body), 201);
  });

  it("answers a repeat although the visit is over or the list is full", async () => {
    const visit = await plan();
    const body = { text: EVENING, externalId: "app-question-1" };
    const { question } = await data<{ question: Question }>(
      await add(visit.id, body),
      201,
    );
    await getPrismaClient().encounterQuestion.createMany({
      data: Array.from({ length: 49 }, (_, i) => ({
        userId: OWNER_ID,
        encounterId: visit.id,
        textEncrypted: encryptToBytes(`Question ${i}`),
        position: 1 + i,
      })),
    });
    expect(
      (await data<{ question: Question }>(await add(visit.id, body))).question,
    ).toEqual(question);
    await data(await patch(visit.id, { status: "DONE" }));
    expect(
      (await data<{ question: Question }>(await add(visit.id, body))).question,
    ).toEqual(question);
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
      { text: EVENING, externalId: "" },
      { text: EVENING, externalId: "<Question: 0x600003e04a40>" },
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

  it("takes turns with an edit of the visit alone", async () => {
    const visit = await plan({}, [EVENING]);
    const later = (hours: number) =>
      new Date(Date.now() + 9 * DAY + hours * 60 * 60 * 1000).toISOString();
    // Both move the visit and with it its reminder. In different lock orders
    // they would wait for each other until one is thrown out with a 500.
    for (let round = 0; round < 12; round++) {
      const { questionsRevision } = await read(visit.id);
      const answers = await Promise.all([
        patch(visit.id, {
          occurredAt: later(round),
          questions: [{ text: `Round ${round}`, done: false }],
          questionsRevision,
        }),
        patch(visit.id, { occurredAt: later(round + 0.5) }),
      ]);
      expect(answers.map((r) => r.status)).toEqual([200, 200]);
    }
  });

  it("writes no question when another field of the edit is refused", async () => {
    const visit = await plan({}, [EVENING]);
    await refusal(
      await patch(visit.id, {
        questions: [],
        questionsRevision: visit.questionsRevision,
        practitionerId: "nobody",
      }),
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
    const { questionsRevision } = after;
    expect(
      texts(
        await data<Visit>(
          await patch(visit.id, { questions: [], questionsRevision }),
        ),
      ),
    ).toEqual([]);
  });

  it("refuses a list without the revision it was edited from", async () => {
    const visit = await plan({}, [EVENING]);
    await data(await add(visit.id, { text: BLOOD }), 201);
    // The first device never saw the second question. Unchecked, this edit
    // would delete it.
    const body = {
      reason: "Changed",
      questions: [{ ...visit.questions[0], done: true }],
    };
    await refusal(await patch(visit.id, body), 422, "encounter.invalid");
    const after = (await read(visit.id)) as Visit & { reason: string };
    expect(after.reason).toBe("Annual check");
    expect(after.questions.map(({ text, done }) => [text, done])).toEqual([
      [EVENING, false],
      [BLOOD, false],
    ]);
  });

  it("refuses null, 51 entries, one id twice and a revision on its own", async () => {
    const visit = await plan({}, [EVENING]);
    const id = visit.questions[0].id;
    const { questionsRevision } = visit;
    for (const body of [
      { questions: null, questionsRevision },
      {
        questionsRevision,
        questions: Array.from({ length: 51 }, (_, i) => ({
          text: `Question ${i}`,
          done: false,
        })),
      },
      {
        questionsRevision,
        questions: [
          { id, text: EVENING, done: false },
          { id, text: BLOOD, done: false },
        ],
      },
      { questionsRevision },
    ]) {
      await refusal(await patch(visit.id, body), 422, "encounter.invalid");
    }
  });

  it("takes fifty questions of 500 characters", async () => {
    const visit = await plan();
    const after = await data<Visit>(
      await patch(visit.id, {
        questionsRevision: visit.questionsRevision,
        questions: Array.from({ length: 50 }, (_, i) => ({
          text: `${String(i).padStart(3, "0")}${"ü".repeat(497)}`,
          done: false,
        })),
      }),
    );
    expect(after.questions).toHaveLength(50);
  });
});

/** Sessions of this database waiting for a lock another one holds. */
async function waiters(n: number) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const [row] = await getPrismaClient().$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row.n >= n) return;
    if (Date.now() > deadline) throw new Error(`fewer than ${n} lock waiters`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * Run two writes that meet at a reminder. A third session holds its row until
 * both wait, `first` in front, so the meeting happens every time: when `first`
 * takes the reminder before the visit, the release hands it the reminder while
 * `second` holds the visit and wants the reminder, and Postgres cancels one.
 */
async function meetAt<A, B>(
  reminderId: string,
  first: () => Promise<A>,
  second: () => Promise<B>,
): Promise<[A, B]> {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let started = () => {};
  const holding = new Promise<void>((resolve) => (started = resolve));
  const holder = getPrismaClient().$transaction(
    async (tx) => {
      await tx.$queryRaw`
        SELECT 1 AS n FROM "measurement_reminders"
         WHERE "id" = ${reminderId} FOR UPDATE`;
      started();
      await held;
    },
    { timeout: 30_000 },
  );
  await holding;
  try {
    const one = first();
    await waiters(1);
    const two = second();
    await waiters(2);
    release();
    return await Promise.all([one, two]);
  } finally {
    release();
    await holder;
  }
}

describe("a visit and its reminder, written at once", () => {
  const reminderOf = async (id: string) => {
    const { reminderId } = await getPrismaClient().encounter.findUniqueOrThrow({
      where: { id },
    });
    expect(reminderId).not.toBeNull();
    return reminderId!;
  };
  const remove = (id: string) =>
    deleteEncounter(request("DELETE", `/api/encounters/${id}`), at({ id }));
  /** An edit that moves the visit and with it its reminder. */
  const move = (id: string) =>
    patch(id, { occurredAt: new Date(Date.now() + 9 * DAY).toISOString() });

  it("deletes the visit while another device moves it", async () => {
    const visit = await plan();
    const [deleted, moved] = await meetAt(
      await reminderOf(visit.id),
      () => remove(visit.id),
      () => move(visit.id),
    );
    expect([deleted.status, moved.status]).toEqual([200, 404]);
    const reminders = await getPrismaClient().measurementReminder.findMany();
    expect(reminders.every((row) => row.deletedAt && !row.enabled)).toBe(true);
  });

  it("deletes the visit after the other device's move", async () => {
    const visit = await plan();
    const [moved, deleted] = await meetAt(
      await reminderOf(visit.id),
      () => move(visit.id),
      () => remove(visit.id),
    );
    expect([moved.status, deleted.status]).toEqual([200, 200]);
    const reminders = await getPrismaClient().measurementReminder.findMany();
    expect(reminders.every((row) => row.deletedAt && !row.enabled)).toBe(true);
  });

  it("answers both when each of two devices repeats its write", async () => {
    for (let round = 0; round < 10; round++) {
      const visit = await plan();
      const answers = await Promise.all([
        move(visit.id),
        remove(visit.id),
        move(visit.id),
        remove(visit.id),
      ]);
      for (const { status } of answers) expect([200, 404]).toContain(status);
      expect([answers[1].status, answers[3].status]).toEqual([200, 200]);
    }
  });

  it("deletes a checkup while the visit that closes it is marked done", async () => {
    const prisma = getPrismaClient();
    const checkup = await prisma.measurementReminder.create({
      data: {
        userId: OWNER_ID,
        label: "Skin check",
        intervalDays: 365,
        nextDueAt: new Date(),
      },
    });
    const visit = await prisma.encounter.create({
      data: {
        userId: OWNER_ID,
        occurredAt: new Date(Date.now() - DAY),
        status: "NO_SHOW",
        kind: "SPECIALIST",
        reminderId: checkup.id,
      },
    });
    const [deleted, done] = await meetAt(
      checkup.id,
      () =>
        deleteReminder(
          request("DELETE", `/api/measurement-reminders/${checkup.id}`),
          at({ id: checkup.id }),
        ),
      () => patch(visit.id, { status: "DONE" }),
    );
    expect([deleted.status, done.status]).toEqual([200, 200]);
    expect(
      await prisma.encounter.findUniqueOrThrow({ where: { id: visit.id } }),
    ).toMatchObject({ status: "DONE", reminderId: null });
  });

  it("replaces the account's reminders, as a restore or a wipe does, during an edit", async () => {
    const visit = await plan();
    const [, moved] = await meetAt(
      await reminderOf(visit.id),
      () =>
        getPrismaClient().$transaction(
          async (tx) => {
            await lockAccountReadings(tx, OWNER_ID);
            await restoreRemindersData(
              tx,
              OWNER_ID,
              { measurementReminders: [], measurementReminderEvents: [] },
              [],
            );
            await tx.encounter.deleteMany({ where: { userId: OWNER_ID } });
          },
          { timeout: 30_000 },
        ),
      () => move(visit.id),
    );
    expect(moved.status).toBe(404);
  });

  it("erases the account during an edit", async () => {
    const visit = await plan();
    const [, moved] = await meetAt(
      await reminderOf(visit.id),
      () =>
        getPrismaClient().$transaction(
          (tx) => eraseAccount(tx, OWNER_ID, "managed_profile_deleted"),
          { timeout: 30_000 },
        ),
      () => move(visit.id),
    );
    expect(moved.status).toBe(404);
  });

  it("purges a deleted visit's old reminder while the visit is restored", async () => {
    const prisma = getPrismaClient();
    const visit = await plan();
    const reminderId = await reminderOf(visit.id);
    await data(await remove(visit.id));
    const long = new Date(Date.now() - 4000 * DAY);
    await prisma.measurementReminder.update({
      where: { id: reminderId },
      data: { deletedAt: long },
    });
    const [purged, restored] = await meetAt(
      reminderId,
      () => purgeSoftDeletedTable(prisma, "MeasurementReminder"),
      () =>
        restoreEncounter(
          request("POST", `/api/encounters/${visit.id}/restore`),
          at({ id: visit.id }),
        ),
    );
    expect(restored.status).toBe(200);
    expect(purged.deleted).toBe(1);
  });
});

describe("a question deleted before its create comes again", () => {
  const late = { text: EVENING, externalId: "app-question-1" };

  it("stays deleted, on a planned and on a finished visit", async () => {
    const visit = await plan();
    const { question } = await data<{ question: Question }>(
      await add(visit.id, late),
      201,
    );
    await data(await drop(visit.id, question.id));
    const again = await add(visit.id, late);
    const body = (await again.json()) as { meta: Record<string, unknown> };
    expect(again.status).toBe(410);
    expect(body.meta).toMatchObject({
      errorCode: "encounter.question.deleted_in_healthlog",
      reason: "deleted_in_healthlog",
      id: question.id,
    });
    expect((await read(visit.id)).questions).toEqual([]);
    // The same words under an id of their own are another question.
    await data(await add(visit.id, { ...late, externalId: "app-2" }), 201);
    await data(await patch(visit.id, { status: "DONE" }));
    expect((await add(visit.id, late)).status).toBe(410);
  });

  it("stays deleted when the whole list left it out, and keeps no words", async () => {
    const visit = await plan();
    await data(await add(visit.id, late), 201);
    await data(await add(visit.id, { text: BLOOD }), 201);
    const { questionsRevision } = await read(visit.id);
    await data(await patch(visit.id, { questions: [], questionsRevision }));
    expect((await add(visit.id, late)).status).toBe(410);
    const row = await getPrismaClient().encounter.findUniqueOrThrow({
      where: { id: visit.id },
    });
    expect(row.deletedQuestions).toEqual([
      expect.stringMatching(/^\S+ app-question-1$/),
    ]);
  });

  it("stays deleted after a backup is restored", async () => {
    const visit = await plan();
    const { question } = await data<{ question: Question }>(
      await add(visit.id, late),
      201,
    );
    await data(await drop(visit.id, question.id));
    const prisma = getPrismaClient();
    for (const purpose of ["portable-export", "disaster-recovery"] as const) {
      const section = await buildVisitsBackupSection(prisma, OWNER_ID, {
        purpose,
      });
      const parsed = backupPayloadSchema.parse({
        exportedAt: new Date().toISOString(),
        userId: OWNER_ID,
        ...JSON.parse(JSON.stringify(section)),
      });
      await prisma.$transaction((tx) =>
        restoreVisitsData(tx, OWNER_ID, parsed, []),
      );
      expect((await add(visit.id, late)).status, purpose).toBe(410);
    }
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
    const { questionsRevision } = done;
    await refusal(
      await patch(visit.id, { questions: [], questionsRevision }),
      409,
      locked,
    );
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
  async function planOn(
    days: number,
    questions: string[],
    done?: string,
    kind = "SPECIALIST",
  ) {
    const key = shiftDateKey(userDayKey(new Date(), TZ), days);
    const nine = startOfLocalDayKey(key, TZ).getTime() + 9.5 * 60 * 60 * 1000;
    const visit = await plan(
      { occurredAt: new Date(nine).toISOString(), kind },
      questions,
    );
    const ticked = visit.questions.find((q) => q.text === done);
    if (ticked) await data(await change(visit.id, ticked.id, { done: true }));
    return { key, visit };
  }

  const report = (
    key: string,
    encounterId?: string,
    leaves: string[] = ["VISIT_QUESTIONS"],
  ) =>
    collectDoctorReportData(
      OWNER_ID,
      {
        start: startOfLocalDayKey(shiftDateKey(key, -90), TZ),
        end: dayEnd(key),
        days: 90,
      },
      selectionFromLeaves(leaves as never),
      { encounterId },
    );

  it("carries the open questions of the named visit, and of no other", async () => {
    await planOn(3, ["For another doctor"]);
    const { key, visit } = await planOn(7, [EVENING, BLOOD], BLOOD);
    const collected = await report(key, visit.id);
    expect(collected.visitQuestions).toHaveLength(1);
    expect(collected.visitQuestions?.[0].questions).toEqual([EVENING]);
    expect(JSON.stringify(collected)).not.toContain("For another doctor");
    // Nobody chose the leaf: a saved selection never starts to carry them.
    expect((await report(key, visit.id, ["VISITS"])).visitQuestions).toBeNull();
    // Nobody named the visit: the leaf alone does not say whose questions.
    expect((await report(key)).visitQuestions).toBeNull();
  });

  it("carries nothing for a day that has passed or a visit no longer planned", async () => {
    const { key, visit } = await planOn(-2, [EVENING]);
    expect((await report(key, visit.id)).visitQuestions).toBeNull();
    const next = await planOn(2, [BLOOD]);
    await data(await patch(next.visit.id, { status: "CANCELLED" }));
    expect((await report(next.key, next.visit.id)).visitQuestions).toBeNull();
    expect(visit.questions).toHaveLength(1);
  });

  /** Today's own window, as the app sends it: the end is now. */
  const untilNow = () => ({
    start: new Date(Date.now() - 90 * DAY),
    end: new Date(),
    days: 90,
  });
  const printed = (collected: { visitQuestions?: unknown }) =>
    (
      collected.visitQuestions as Array<{ questions: string[] }> | null
    )?.flatMap((group) => group.questions) ?? null;

  it("prints the named visit alone, whatever the end of the period", async () => {
    const skin = await planOn(7, ["For the dermatologist"]);
    const gp = await planOn(7, ["For the GP"], undefined, "ROUTINE");
    await planOn(0, ["For today's visit"]);
    // Named by nobody, neither prints.
    expect(printed(await report(gp.key))).toBeNull();
    const named = (encounterId: string, range = untilNow()) =>
      collectDoctorReportData(
        OWNER_ID,
        range,
        selectionFromLeaves(["VISIT_QUESTIONS"]),
        { encounterId },
      );
    const collected = await named(gp.visit.id);
    expect(printed(collected)).toEqual(["For the GP"]);
    expect(collected.visitQuestions?.[0].day).toBe(gp.key);
    expect(printed(await named(skin.visit.id))).toEqual([
      "For the dermatologist",
    ]);
    // The rules of the visit itself still hold: planned, and not over.
    await data(await patch(gp.visit.id, { status: "CANCELLED" }));
    expect(printed(await named(gp.visit.id))).toBeNull();
    const past = await planOn(-1, ["Too late"]);
    expect(printed(await named(past.visit.id))).toBeNull();
    expect(printed(await named("no-such-visit"))).toBeNull();
  });

  it("takes the visit on the export and refuses one that is not the caller's", async () => {
    const skin = await planOn(7, ["For the dermatologist"]);
    const gp = await planOn(7, ["For the GP"], undefined, "ROUTINE");
    const run = (encounterId: string) =>
      exportRecord(
        request("POST", "/api/export/health-record", {
          format: "fhir",
          range: { days: 90 },
          selection: { v: 2, leaves: ["PATIENT_IDENTITY", "VISIT_QUESTIONS"] },
          encounterId,
        }),
      );
    const res = await run(gp.visit.id);
    expect(res.status).toBe(200);
    const file = await res.text();
    expect(file).toContain("For the GP");
    expect(file).not.toContain("For the dermatologist");
    // Ticked for this visit, not for the next report: the remembered
    // selection leaves it out.
    const { reportSelectionJson } =
      await getPrismaClient().user.findUniqueOrThrow({
        where: { id: OWNER_ID },
      });
    expect(reportSelectionJson).toMatchObject({ leaves: ["PATIENT_IDENTITY"] });

    const theirs = await getPrismaClient().encounter.create({
      data: { userId: STRANGER_ID, occurredAt: new Date(), status: "PLANNED" },
    });
    await deleteEncounter(
      request("DELETE", `/api/encounters/${skin.visit.id}`),
      at({ id: skin.visit.id }),
    );
    for (const id of [theirs.id, skin.visit.id, "no-such-visit"]) {
      await refusal(await run(id), 422, "export.encounter.unknown");
    }
  });

  it("freezes the visit onto a share link", async () => {
    const prisma = getPrismaClient();
    await planOn(7, ["For the dermatologist"]);
    const gp = await planOn(7, ["For the GP"], undefined, "ROUTINE");
    const share = async (over: Record<string, unknown> = {}) =>
      createShareLink(
        request("POST", "/api/share-links", {
          label: "Practice",
          rangeStart: new Date(Date.now() - 90 * DAY).toISOString(),
          expiresAt: new Date(Date.now() + 14 * DAY).toISOString(),
          selection: { v: 2, leaves: ["PATIENT_IDENTITY", "VISIT_QUESTIONS"] },
          ...over,
        }),
      );
    const opened = async (res: Response) => {
      const link = await data<{ token: string }>(res, 201);
      return async () => {
        const context = await resolveShareToken(link.token);
        return printed((await loadShareViewData(context!)).report!);
      };
    };
    const named = await opened(await share({ encounterId: gp.visit.id }));
    const open = await opened(await share());
    expect(await named()).toEqual(["For the GP"]);
    // A link that names no visit shows no question, on no day it is opened:
    // it lives for weeks, and the next visit may be with somebody else.
    expect(await open()).toBeNull();
    await planOn(0, ["For today's visit"]);
    expect(await open()).toBeNull();
    expect(await named()).toEqual(["For the GP"]);

    // A visit gone for good leaves the link without questions; it never falls
    // back to whichever visit is on the day.
    await prisma.encounter.delete({ where: { id: gp.visit.id } });
    expect(await named()).toBeNull();

    await refusal(
      await share({ encounterId: gp.visit.id }),
      422,
      "share-link.encounter.unknown",
    );
  });

  it("offers the picker row only while a visit ahead has an open question", async () => {
    const offered = async () =>
      (
        await data<{ records: { visitQuestions: boolean } }>(
          await readPresence(
            new NextRequest("http://localhost/api/insights/presence?detail=1"),
          ),
        )
      ).records.visitQuestions;
    await planOn(-1, ["Never asked"]);
    expect(await offered()).toBe(false);
    const { visit } = await planOn(0, [EVENING]);
    expect(await offered()).toBe(true);
    await data(await drop(visit.id, visit.questions[0].id));
    expect(await offered()).toBe(false);
  });

  it("rides the export: first section of the FHIR document, text only", async () => {
    const { key, visit } = await planOn(7, [EVENING, "5 < 6 & more?"]);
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
        encounterId: visit.id,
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

/**
 * One request and one answer per route, for the clients that check their own
 * decoding against them (`CONTRACT_EXAMPLES_DIR`). The ids and texts are this
 * test's; a link's token and passphrase are replaced.
 */
describe("the contract examples", () => {
  async function shown(
    route: string,
    res: Response,
    status: number,
    sent?: unknown,
    hide: string[] = [],
  ): Promise<Record<string, unknown>> {
    const body = (await res.clone().json()) as {
      data: Record<string, unknown> | null;
      meta?: Record<string, unknown>;
    };
    expect(res.status, JSON.stringify(body)).toBe(status);
    if (sent !== undefined) contractExample(route, "request", sent);
    const file = structuredClone(body);
    for (const field of hide) file.data![field] = "example";
    if (file.meta?.requestId) file.meta.requestId = "example";
    contractExample(route, "response", file);
    return (body.data ?? {}) as Record<string, unknown>;
  }

  it("cover every question route, its refusals, the export and the link", async () => {
    const visit = await plan({}, [EVENING, BLOOD]);
    const list = "encounters-id-questions";
    const item = "encounters-id-questions-questionid";
    const whole = "encounters-id";

    const added = { text: PLANE };
    const { question } = await shown(
      `${list}.post`,
      await add(visit.id, added),
      201,
      added,
    );
    const own = { text: PLANE, externalId: "0b9f6a1e-app-question" };
    const { question: mine } = await shown(
      `${list}.post-external-id`,
      await add(visit.id, own),
      201,
      own,
    );
    await shown(
      `${list}.post-external-id-repeat`,
      await add(visit.id, own),
      200,
      own,
    );
    await data(await drop(visit.id, (mine as Question).id));
    await shown(
      `${list}.post-external-id-deleted`,
      await add(visit.id, own),
      410,
      own,
    );
    const ticked = { done: true };
    const planeId = (question as Question).id;
    await shown(
      `${item}.patch`,
      await change(visit.id, planeId, ticked),
      200,
      ticked,
    );
    await shown(`${item}.delete`, await drop(visit.id, planeId), 200);
    await shown(`${item}.delete-repeat`, await drop(visit.id, planeId), 200);
    await shown(
      `${item}.patch-question-not-found`,
      await change(visit.id, planeId, ticked),
      404,
      ticked,
    );
    await shown(
      `${list}.post-visit-not-found`,
      await add("cm0unknown000000000000000", added),
      404,
      added,
    );
    const empty = { text: "" };
    await shown(`${list}.post-invalid`, await add(visit.id, empty), 422, empty);

    const get = () =>
      getEncounter(
        request("GET", `/api/encounters/${visit.id}`),
        at({ id: visit.id }),
      );
    const current = await shown(`${whole}.get`, await get(), 200);
    await shown(
      "encounters.get",
      await listEncounters(request("GET", "/api/encounters")),
      200,
    );

    const [evening, blood] = current.questions as Question[];
    const replace = {
      questions: [
        { ...blood, done: true },
        { ...evening },
        { text: PLANE, done: false },
      ],
      questionsRevision: current.questionsRevision,
    };
    const unchecked = { questions: replace.questions };
    await shown(
      `${whole}.patch-questions-without-revision`,
      await patch(visit.id, unchecked),
      422,
      unchecked,
    );
    await shown(
      `${whole}.patch-questions`,
      await patch(visit.id, replace),
      200,
      replace,
    );
    await shown(
      `${whole}.patch-questions-changed`,
      await patch(visit.id, replace),
      409,
      replace,
    );

    const forVisit = {
      selection: { v: 2, leaves: ["PATIENT_IDENTITY", "VISIT_QUESTIONS"] },
      encounterId: visit.id,
    };
    const exported = { format: "pdf", range: { days: 90 }, ...forVisit };
    const run = (body: unknown) =>
      exportRecord(request("POST", "/api/export/health-record", body));
    // The answer is the file, so only its request is an example.
    expect((await run(exported)).status).toBe(200);
    contractExample("export-health-record.post-visit", "request", exported);
    const gone = { ...exported, encounterId: "cm0unknown000000000000000" };
    await shown(
      "export-health-record.post-visit-unknown",
      await run(gone),
      422,
      gone,
    );
    const link = {
      label: "Practice",
      rangeStart: new Date(Date.now() - 90 * DAY).toISOString(),
      expiresAt: new Date(Date.now() + 14 * DAY).toISOString(),
      ...forVisit,
    };
    const make = (body: unknown) =>
      createShareLink(request("POST", "/api/share-links", body));
    await shown("share-links.post-visit", await make(link), 201, link, [
      "token",
      "passphrase",
      "shareUrl",
      "qrUrl",
    ]);
    const lost = { ...link, encounterId: gone.encounterId };
    await shown("share-links.post-visit-unknown", await make(lost), 422, lost);

    await getPrismaClient().encounterQuestion.createMany({
      data: Array.from({ length: 47 }, (_, i) => ({
        userId: OWNER_ID,
        encounterId: visit.id,
        textEncrypted: encryptToBytes(`Question ${i}`),
        position: 3 + i,
      })),
    });
    await shown(`${list}.post-limit`, await add(visit.id, added), 422, added);

    await data(await patch(visit.id, { status: "DONE" }));
    await shown(`${list}.post-locked`, await add(visit.id, added), 409, added);
    await shown(
      `${item}.patch-locked`,
      await change(visit.id, blood.id, { done: false }),
      409,
      { done: false },
    );
    await shown(`${item}.delete-locked`, await drop(visit.id, blood.id), 409);
    const locked = {
      questions: [],
      questionsRevision: (await read(visit.id)).questionsRevision,
    };
    await shown(
      `${whole}.patch-questions-locked`,
      await patch(visit.id, locked),
      409,
      locked,
    );
  });
});
