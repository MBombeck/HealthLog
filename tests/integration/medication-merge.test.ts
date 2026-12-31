/**
 * An Apple Health medication that is one the person already tracks (#2247),
 * over the real routes and real Postgres: the merge, what the phone sends
 * afterwards, and the way back.
 *
 * Held throughout: no recorded dose is lost, none is there twice, and no
 * stock is counted twice.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import { hashToken } from "@/lib/auth/hmac";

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

const USER = "user-medication-merge";
const STOCK = 30;
const DAY_MS = 86_400_000;
const MIDNIGHT = Math.floor(Date.now() / DAY_MS) * DAY_MS;
/** `time` UTC, `days` days ago. */
const ago = (days: number, time: string) => {
  const [h, m] = time.split(":").map(Number);
  return new Date(MIDNIGHT - days * DAY_MS + (h! * 60 + m!) * 60_000);
};
const CREATED = ago(30, "00:00");
const prisma = () => getPrismaClient();

async function addUser(id: string) {
  await prisma().user.create({
    data: {
      id,
      username: id,
      email: `${id}@example.test`,
      timezone: "UTC",
      locale: "en",
      onboardingCompletedAt: new Date(),
    },
  });
}

async function signIn(userId: string) {
  headerJar.clear();
  const session = await prisma().session.create({
    data: { userId, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
  return session;
}

beforeEach(async () => {
  await truncateAllTables(prisma());
  cookieJar.clear();
  await addUser(USER);
  await signIn(USER);
});

const DAILY = {
  create: [{ windowStart: "08:00", windowEnd: "10:00", timesOfDay: ["08:00"] }],
};

async function addMedication(
  userId: string,
  data: {
    name: string;
    apple?: string;
    asNeeded?: boolean;
    trackIntake?: boolean;
  },
): Promise<string> {
  const { apple, asNeeded = false, ...rest } = data;
  const med = await prisma().medication.create({
    data: {
      userId,
      dose: "5 mg",
      createdAt: CREATED,
      asNeeded,
      ...rest,
      ...(apple && { externalSource: "APPLE_HEALTH", externalId: apple }),
      ...(!apple && !asNeeded && { schedules: DAILY }),
    },
  });
  await prisma().medicationInventoryItem.create({
    data: {
      userId,
      medicationId: med.id,
      state: "ACTIVE",
      unitsTotal: STOCK,
      unitsRemaining: STOCK,
      createdAt: CREATED,
    },
  });
  return med.id;
}

async function pair(over: { asNeeded?: boolean } = {}) {
  return {
    own: await addMedication(USER, { name: "Ramipril", ...over }),
    apple: await addMedication(USER, { name: "Ramipril 5 mg", apple: "hk-1" }),
  };
}

function request(method: string, path: string, body?: unknown, key?: string) {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(key && { "idempotency-key": key }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}
const params = (id: string) => ({ params: Promise.resolve({ id }) });
async function answer<T = Record<string, unknown>>(res: Response) {
  const json = (await res.json()) as {
    data: T;
    meta?: { errorCode?: string };
  };
  return { status: res.status, data: json.data, code: json.meta?.errorCode };
}

interface View {
  candidates: { id: string; differs: boolean }[];
  suggestedId: string | null;
  merged: {
    medicationId: string;
    separableUntil: string | null;
    returning: number;
  } | null;
  preview: { moved: number; joined: number; setsAside: boolean } | null;
}
async function view(id: string, into?: string) {
  const { GET } = await import("@/app/api/medications/[id]/merge/route");
  const query = into ? `?into=${into}` : "";
  return answer<View>(
    await GET(
      request("GET", `/api/medications/${id}/merge${query}`),
      params(id),
    ),
  );
}
async function postMerge(id: string, into: string, expected: unknown) {
  const { POST } = await import("@/app/api/medications/[id]/merge/route");
  return answer(
    await POST(
      request("POST", `/api/medications/${id}/merge`, { into, expected }),
      params(id),
    ),
  );
}
/** Preview, then confirm exactly that. */
async function merge(id: string, into: string) {
  const { data } = await view(id, into);
  const { moved, joined } = data.preview!;
  const done = await postMerge(id, into, { moved, joined });
  expect(done.status, JSON.stringify(done)).toBe(200);
  return { moved, joined };
}
async function separate(id: string) {
  const { DELETE } = await import("@/app/api/medications/[id]/merge/route");
  return answer(
    await DELETE(request("DELETE", `/api/medications/${id}/merge`), params(id)),
  );
}

const hk = (medicationId: string, externalId: string, takenAt: Date) => ({
  medicationId,
  takenAt: takenAt.toISOString(),
  source: "APPLE_HEALTH",
  externalId,
});
async function sync(entries: unknown[]) {
  const { POST } = await import("@/app/api/medications/intake/bulk/route");
  const res = await answer<{
    entries: { status: string; reason?: string; id?: string }[];
  }>(await POST(request("POST", "/api/medications/intake/bulk", { entries })));
  expect(res.status, JSON.stringify(res)).toBe(200);
  return res.data.entries.map((e) => e.reason ?? e.status);
}
async function take(id: string, takenAt: Date) {
  const { POST } = await import("@/app/api/medications/[id]/intake/route");
  const res = await answer<{ id: string }>(
    await POST(
      request("POST", `/api/medications/${id}/intake`, {
        takenAt: takenAt.toISOString(),
        skipped: false,
      }),
      params(id),
    ),
  );
  expect(res.status, JSON.stringify(res)).toBe(201);
  return res;
}
/** A token as the medication's API switch mints it. */
async function endpointToken(medicationId: string): Promise<string> {
  const raw = `hlk_${medicationId.padEnd(64, "0")}`;
  await prisma().apiToken.create({
    data: {
      userId: USER,
      name: "Shortcut",
      tokenHash: hashToken(raw),
      permissions: ["medication:ingest", `medication:${medicationId}:ingest`],
    },
  });
  return raw;
}
async function ingest(token: string, medicationName: string, key: string) {
  const { POST } = await import("@/app/api/ingest/medication/route");
  const sent = request("POST", "/api/ingest/medication", {
    medicationName,
    idempotencyKey: key,
  });
  sent.headers.set("authorization", `Bearer ${token}`);
  return answer<{ medicationId: string }>(await POST(sent));
}
async function endpoint(id: string, enabled?: boolean) {
  const { GET, PUT } =
    await import("@/app/api/medications/[id]/api-endpoint/route");
  const path = `/api/medications/${id}/api-endpoint`;
  return answer<{ enabled: boolean }>(
    enabled === undefined
      ? await GET(request("GET", path), params(id))
      : await PUT(request("PUT", path, { enabled }), params(id)),
  );
}
async function deleteInHealth(externalIds: string[]) {
  const { DELETE } =
    await import("@/app/api/medications/intake/by-external-ids/route");
  const res = await answer<{ deletedCount: number }>(
    await DELETE(
      request("DELETE", "/api/medications/intake/by-external-ids", {
        externalIds,
      }),
    ),
  );
  expect(res.status).toBe(200);
  return res.data.deletedCount;
}
async function listed(): Promise<string[]> {
  const { GET } = await import("@/app/api/medications/route");
  const { data } = await answer<{ id: string }[]>(
    await GET(request("GET", "/api/medications")),
  );
  return data.map((m) => m.id).sort();
}

const live = (medicationId: string) =>
  prisma().medicationIntakeEvent.findMany({
    where: {
      medicationId,
      deletedAt: null,
      OR: [{ takenAt: { not: null } }, { skipped: true, autoMissed: false }],
    },
    orderBy: { takenAt: "asc" },
  });
const takes = async (medicationId: string) =>
  (await live(medicationId)).map((r) => [
    r.takenAt!.toISOString(),
    r.externalId,
  ]);
async function stock(medicationId: string): Promise<number> {
  const items = await prisma().medicationInventoryItem.findMany({
    where: { medicationId },
  });
  return items.reduce((sum, i) => sum + Number(i.unitsRemaining), 0);
}

describe("merging", () => {
  it("moves the doses, keeps the shared one once and counts no stock again", async () => {
    const { own, apple } = await pair();
    await take(own, ago(3, "08:02"));
    await sync([
      hk(apple, "d-3", ago(3, "08:04")),
      hk(apple, "d-2", ago(2, "08:10")),
    ]);
    const before = [await stock(own), await stock(apple)];

    const { data } = await view(apple);
    expect(data.candidates.map((c) => c.id)).toEqual([own]);
    expect(data.suggestedId).toBe(own);

    expect(await merge(apple, own)).toEqual({ moved: 1, joined: 1 });
    expect(await takes(own)).toEqual([
      [ago(3, "08:02").toISOString(), "d-3"],
      [ago(2, "08:10").toISOString(), "d-2"],
    ]);
    expect(await live(apple)).toEqual([]);
    expect([await stock(own), await stock(apple)]).toEqual(before);
    expect(await listed()).toEqual([own]);
    const moved = (await live(own))[1]!;
    expect(moved.scheduledFor).toEqual(ago(2, "08:00"));
  });

  it("previews without writing and refuses counts that are no longer true", async () => {
    const { own, apple } = await pair();
    await sync([hk(apple, "d-2", ago(2, "08:10"))]);
    const { data } = await view(apple, own);
    expect(data.preview).toMatchObject({ moved: 1, joined: 0 });
    await sync([hk(apple, "d-1", ago(1, "08:10"))]);

    const res = await postMerge(apple, own, { moved: 1, joined: 0 });
    expect(res).toMatchObject({
      status: 409,
      code: "medications.merge.changed",
    });
    expect(await live(apple)).toHaveLength(2);
    expect(await live(own)).toHaveLength(0);
    expect(await listed()).toEqual([own, apple].sort());
  });

  it("merges Apple Health medications only, and only into an own tracked one", async () => {
    const { own, apple } = await pair();
    const other = await addMedication(USER, { name: "Other", apple: "hk-2" });
    const record = await addMedication(USER, {
      name: "Record",
      trackIntake: false,
    });
    const none = { moved: 0, joined: 0 };
    expect((await postMerge(own, apple, none)).code).toBe(
      "medications.merge.notAppleHealth",
    );
    for (const into of [other, record, apple]) {
      expect((await postMerge(apple, into, none)).code).toBe(
        "medications.merge.target",
      );
    }
    await addUser("stranger");
    const foreign = await addMedication("stranger", { name: "Ramipril" });
    expect((await postMerge(apple, foreign, none)).code).toBe(
      "medications.merge.target",
    );
  });

  it("hands linked records over and back", async () => {
    const { own, apple } = await pair();
    const effect = await prisma().medicationSideEffect.create({
      data: {
        userId: USER,
        medicationId: apple,
        occurredAt: ago(2, "12:00"),
        category: "GI",
        entry: "NAUSEA",
        severity: 2,
      },
    });
    // One condition both are linked to, one only the merged medication is.
    const [shared, onlyApple] = await Promise.all(
      ["Hypertension", "Migraine"].map((label) =>
        prisma().illnessEpisode.create({
          data: { userId: USER, label, type: "OTHER", onsetAt: CREATED },
        }),
      ),
    );
    await prisma().medicationConditionLink.createMany({
      data: [
        [own, shared!.id],
        [apple, shared!.id],
        [apple, onlyApple!.id],
      ].map(([medicationId, episodeId]) => ({
        userId: USER,
        medicationId: medicationId!,
        episodeId: episodeId!,
      })),
    });
    const holders = async () => {
      const links = (medicationId: string) =>
        prisma().medicationConditionLink.count({ where: { medicationId } });
      const { medicationId } =
        await prisma().medicationSideEffect.findUniqueOrThrow({
          where: { id: effect.id },
        });
      return [medicationId, await links(own), await links(apple)];
    };
    await merge(apple, own);
    expect(await holders()).toEqual([own, 2, 1]);
    await separate(apple);
    expect(await holders()).toEqual([apple, 1, 2]);
  });

  it("keeps the seizure diary's rescue dose on the dose it wrote", async () => {
    const { own, apple } = await pair({ asNeeded: true });
    const daily = await addMedication(USER, { name: "Daily" });
    await sync([hk(apple, "d-2", ago(2, "08:10"))]);
    const [given] = await live(apple);
    const type = await prisma().seizureTypeProfile.create({
      data: {
        userId: USER,
        labelEncrypted: encryptToBytes("Big one"),
        ilaeType: "FOCAL_TO_BILATERAL_TC",
        rescueMedicationId: apple,
      },
    });
    const seizure = await prisma().seizureEvent.create({
      data: {
        userId: USER,
        typeProfileId: type.id,
        onsetAt: ago(2, "08:00"),
        loggedByUserId: USER,
        rescueDoses: {
          create: {
            userId: USER,
            medicationId: apple,
            medicationName: "Ramipril 5 mg",
            givenAt: ago(2, "08:10"),
            intakeEventId: given!.id,
          },
        },
      },
    });
    const diary = async () => {
      const dose = await prisma().seizureRescueDose.findFirstOrThrow({
        where: { eventId: seizure.id },
      });
      const { rescueMedicationId } =
        await prisma().seizureTypeProfile.findUniqueOrThrow({
          where: { id: type.id },
        });
      return [dose.medicationId, dose.intakeEventId, rescueMedicationId];
    };
    expect((await view(apple, daily)).code).toBe("medications.merge.rescue");
    await merge(apple, own);
    expect(await diary()).toEqual([own, (await live(own))[0]!.id, own]);
    await separate(apple);
    expect(await diary()).toEqual([apple, given!.id, apple]);
  });
});

describe("what the phone sends afterwards", () => {
  it("answers a create for the merged medication with the one that stays", async () => {
    const { own, apple } = await pair();
    await merge(apple, own);
    const { POST } = await import("@/app/api/medications/route");
    const res = await answer<{ id: string }>(
      await POST(
        request("POST", "/api/medications", {
          name: "Ramipril 5 mg",
          dose: "5 mg",
          externalSource: "APPLE_HEALTH",
          externalId: "hk-1",
          schedules: [],
        }),
      ),
    );
    expect(res.status).toBe(200);
    expect(res.data.id).toBe(own);
    expect(await prisma().medication.count()).toBe(2);
    expect(await listed()).toEqual([own]);
  });

  it("records a dose under either id, once, and draws the stock once", async () => {
    const { own, apple } = await pair();
    await sync([hk(apple, "d-4", ago(4, "08:10"))]);
    await merge(apple, own);
    const before = await stock(own);
    // The old id from a cached create, the new one after the next sync.
    expect(await sync([hk(apple, "d-2", ago(2, "08:10"))])).toEqual([
      "inserted",
    ]);
    expect(await sync([hk(own, "d-1", ago(1, "08:10"))])).toEqual(["inserted"]);
    // The whole history once more, as a fresh install sends it.
    expect(
      await sync([
        hk(own, "d-4", ago(4, "08:10")),
        hk(apple, "d-2", ago(2, "08:10")),
        hk(own, "d-1", ago(1, "08:10")),
      ]),
    ).toEqual(["duplicate", "duplicate", "duplicate"]);
    expect((await takes(own)).map(([, id]) => id)).toEqual([
      "d-4",
      "d-2",
      "d-1",
    ]);
    expect(await live(apple)).toEqual([]);
    expect(await stock(own)).toBe(before - 2);
  });

  it("joins an as-needed dose logged in both places", async () => {
    const { own, apple } = await pair({ asNeeded: true });
    await merge(apple, own);
    await take(own, ago(1, "12:00"));
    expect(
      await sync([
        hk(own, "d-1", ago(1, "12:03")),
        hk(own, "d-2", ago(1, "15:00")),
      ]),
    ).toEqual(["updated", "inserted"]);
    expect(await takes(own)).toEqual([
      [ago(1, "12:00").toISOString(), "d-1"],
      [ago(1, "15:00").toISOString(), "d-2"],
    ]);
    expect(await stock(own)).toBe(STOCK - 2);
  });

  it("follows a deletion in Apple Health, and keeps the person's own dose", async () => {
    const { own, apple } = await pair();
    await take(own, ago(3, "08:02"));
    await sync([
      hk(apple, "d-3", ago(3, "08:04")),
      hk(apple, "d-2", ago(2, "08:10")),
    ]);
    await merge(apple, own);
    await deleteInHealth(["d-3", "d-2"]);
    expect(await takes(own)).toEqual([[ago(3, "08:02").toISOString(), null]]);
  });

  it("takes a single dose under the old id, and answers reads of it 404", async () => {
    const { own, apple } = await pair();
    await merge(apple, own);
    await take(apple, ago(1, "08:05"));
    expect(await live(own)).toHaveLength(1);
    const { GET, PUT } = await import("@/app/api/medications/[id]/route");
    const path = `/api/medications/${apple}`;
    expect((await GET(request("GET", path), params(apple))).status).toBe(404);
    expect(
      (await PUT(request("PUT", path, { active: true }), params(apple))).status,
    ).toBe(404);
    expect(await listed()).toEqual([own]);
  });

  it("still refuses Apple Health doses for a medication nothing was merged into", async () => {
    const { own } = await pair();
    const { POST } = await import("@/app/api/medications/intake/bulk/route");
    const res = await answer(
      await POST(
        request("POST", "/api/medications/intake/bulk", {
          entries: [hk(own, "d-1", ago(1, "08:10"))],
        }),
      ),
    );
    expect(res).toMatchObject({
      status: 422,
      code: "medications.intake.bulk.apple_health_not_mirrored",
    });
  });

  it("sends on a dose that reached the merged medication during the merge", async () => {
    const { own, apple } = await pair();
    await merge(apple, own);
    await prisma().medicationIntakeEvent.create({
      data: {
        userId: USER,
        medicationId: apple,
        scheduledFor: ago(2, "08:10"),
        takenAt: ago(2, "08:10"),
        source: "APPLE_HEALTH",
        takenVia: "APPLE_HEALTH",
        externalId: "d-2",
      },
    });
    await sync([hk(own, "d-1", ago(1, "08:10"))]);
    expect(await live(apple)).toEqual([]);
    expect((await takes(own)).map(([, id]) => id)).toEqual(["d-2", "d-1"]);
  });
});

describe("a token of the merged medication", () => {
  it("keeps recording, on the one that stays, under either name", async () => {
    const { own, apple } = await pair();
    const token = await endpointToken(apple);
    await merge(apple, own);

    const first = await ingest(token, "Ramipril 5 mg", "key-1");
    expect(first.status, JSON.stringify(first)).toBe(201);
    expect(first.data.medicationId).toBe(own);
    // The same dose reported again, now under the name that stays.
    const second = await ingest(token, "Ramipril", "key-2");
    expect(second.status, JSON.stringify(second)).toBe(200);
    expect(await live(own)).toHaveLength(1);
    expect(await live(apple)).toHaveLength(0);
    expect(await stock(own)).toBe(STOCK - 1);
    expect(await stock(apple)).toBe(STOCK);
  });

  it("reaches no other medication", async () => {
    const { own, apple } = await pair();
    const other = await addMedication(USER, { name: "Ibuprofen" });
    const token = await endpointToken(apple);
    await merge(apple, own);
    const res = await ingest(token, "Ibuprofen", "key-1");
    expect(res).toMatchObject({
      status: 404,
      code: "ingest.medication.notFound",
    });
    expect(await live(other)).toHaveLength(0);
  });

  it("is counted and ended where the medication lives on", async () => {
    const { own, apple } = await pair();
    const token = await endpointToken(apple);
    await merge(apple, own);
    expect((await endpoint(own)).data.enabled).toBe(true);
    expect((await endpoint(own, false)).status).toBe(200);
    expect((await ingest(token, "Ramipril", "key-1")).status).toBe(401);
  });
});

describe("separating", () => {
  it("restores both medications as they were", async () => {
    const { own, apple } = await pair();
    await take(own, ago(3, "08:02"));
    await sync([
      hk(apple, "d-3", ago(3, "08:04")),
      hk(apple, "d-2", ago(2, "08:10")),
    ]);
    const state = async () => ({
      own: await takes(own),
      apple: await takes(apple),
      stock: [await stock(own), await stock(apple)],
      listed: await listed(),
    });
    const before = await state();
    await merge(apple, own);
    expect((await view(own)).data.merged).toMatchObject({
      medicationId: apple,
      returning: 2,
    });
    expect((await separate(apple)).status).toBe(200);
    expect(await state()).toEqual(before);
    expect((await separate(apple)).status).toBe(404);
    // And the phone goes on as before the merge.
    expect(await sync([hk(apple, "d-2", ago(2, "08:10"))])).toEqual([
      "duplicate",
    ]);
  });

  it("gives back what arrived since, with its stock", async () => {
    const { own, apple } = await pair();
    await merge(apple, own);
    await take(own, ago(2, "08:00"));
    await sync([
      hk(own, "d-2", ago(2, "08:01")),
      hk(own, "d-1", ago(1, "08:10")),
    ]);
    expect(await stock(own)).toBe(STOCK - 2);
    await separate(apple);
    expect(await takes(own)).toEqual([[ago(2, "08:00").toISOString(), null]]);
    expect((await takes(apple)).map(([, id]) => id)).toEqual(["d-2", "d-1"]);
    expect(await stock(own)).toBe(STOCK - 1);
    // The Apple Health one draws them from its own pack.
    expect(await stock(apple)).toBe(STOCK - 2);
  });

  it("carries a correction back and leaves a deleted dose deleted", async () => {
    const { own, apple } = await pair();
    await sync([
      hk(apple, "d-3", ago(3, "08:10")),
      hk(apple, "d-2", ago(2, "08:10")),
      hk(apple, "d-1", ago(1, "08:10")),
    ]);
    await merge(apple, own);
    const [first, second] = await live(own);
    const route =
      await import("@/app/api/medications/[id]/intake/[eventId]/route");
    const event = (eventId: string) => ({
      params: Promise.resolve({ id: own, eventId }),
    });
    const path = (eventId: string) =>
      `/api/medications/${own}/intake/${eventId}`;
    const edited = await route.PUT(
      request("PUT", path(first!.id), {
        takenAt: ago(3, "09:00").toISOString(),
      }),
      event(first!.id),
    );
    expect(edited.status, await edited.clone().text()).toBe(200);
    const deleted = await route.DELETE(
      request("DELETE", path(second!.id)),
      event(second!.id),
    );
    expect(deleted.status).toBe(200);

    await separate(apple);
    expect(await live(own)).toEqual([]);
    expect((await takes(apple)).map(([time]) => time)).toEqual([
      ago(3, "09:00").toISOString(),
      ago(1, "08:10").toISOString(),
    ]);
    // Deleted by the person, so the phone does not bring it back.
    expect(await sync([hk(apple, "d-2", ago(2, "08:10"))])).toEqual([
      "deleted_in_healthlog",
    ]);
  });

  it("brings the automatic record back that a dose had replaced", async () => {
    const { own, apple } = await pair();
    const auto = await prisma().medicationIntakeEvent.create({
      data: {
        userId: USER,
        medicationId: own,
        scheduledFor: ago(2, "08:00"),
        takenAt: ago(2, "08:00"),
        autoRecorded: true,
        takenVia: "AUTO",
        source: "REMINDER",
      },
    });
    await sync([hk(apple, "d-2", ago(2, "08:10"))]);
    await merge(apple, own);
    expect(await takes(own)).toEqual([[ago(2, "08:10").toISOString(), "d-2"]]);
    await separate(apple);
    expect((await live(own)).map((r) => [r.id, r.autoRecorded])).toEqual([
      [auto.id, true],
    ]);
  });

  it("is over after thirty days", async () => {
    const { own, apple } = await pair();
    await merge(apple, own);
    await prisma().medicationMerge.updateMany({
      data: { mergedAt: new Date(Date.now() - 31 * DAY_MS) },
    });
    expect((await view(own)).data.merged).toMatchObject({
      medicationId: apple,
      separableUntil: null,
    });
    expect((await separate(apple)).status).toBe(404);
    expect(await listed()).toEqual([own]);
  });
});

/** As the app sends it: an unscheduled dose names its own time. */
const sent = (
  medicationId: string,
  externalId: string,
  at: Date,
  over: Record<string, unknown> = {},
) => ({
  ...hk(medicationId, externalId, at),
  scheduledFor: at.toISOString(),
  ...over,
});
const skip = { takenAt: undefined, skipped: true };
const details = async (id: string) =>
  (await live(id)).map((r) => [r.externalId, r.doseTaken, r.injectionSite]);

/** Every column of the live doses and the packs, but the sync counters. */
async function rows(...ids: string[]) {
  const where = { medicationId: { in: ids } };
  const plain = (list: object[]) =>
    list.map((row) => ({ ...row, updatedAt: null, syncVersion: null }));
  return {
    doses: plain(
      await prisma().medicationIntakeEvent.findMany({
        where: { ...where, deletedAt: null },
        orderBy: { id: "asc" },
      }),
    ),
    packs: plain(
      await prisma().medicationInventoryItem.findMany({
        where,
        orderBy: { id: "asc" },
      }),
    ),
  };
}

describe("the amount of a dose", () => {
  it("stays what it was under a medication of another strength", async () => {
    const { own, apple } = await pair();
    await prisma().medication.update({
      where: { id: own },
      data: { dose: "10 mg" },
    });
    const token = await endpointToken(apple);
    await sync([sent(apple, "d-3", ago(3, "08:10"))]);
    const before = await rows(own, apple);
    expect((await view(apple)).data).toMatchObject({
      suggestedId: null,
      candidates: [{ id: own, differs: true }],
    });
    await merge(apple, own);
    await sync([sent(own, "d-2", ago(2, "08:10"))]);
    expect(await details(own)).toEqual([
      ["d-3", "5 mg", null],
      ["d-2", "5 mg", null],
    ]);
    await deleteInHealth(["d-2"]);
    await separate(apple);
    expect(await rows(own, apple)).toEqual(before);

    await merge(apple, own);
    await take(apple, ago(1, "08:00"));
    expect((await details(own)).at(-1)).toEqual([null, "5 mg", null]);
    const pressed = await ingest(token, "Ramipril 5 mg", "key-strength");
    expect(pressed.status, JSON.stringify(pressed)).toBe(201);
    expect((await details(own)).at(-1)).toEqual([null, "5 mg", null]);
  });

  it("known to one side only is kept, and taken out again", async () => {
    const { own, apple } = await pair();
    await take(own, ago(5, "08:00"));
    await sync([
      sent(apple, "d-5", ago(5, "08:04"), { doseTaken: "2 mg" }),
      sent(apple, "d-4", ago(4, "08:04"), { doseTaken: "3 mg" }),
    ]);
    await prisma().medicationIntakeEvent.updateMany({
      where: { externalId: { in: ["d-5", "d-4"] } },
      data: { injectionSite: "ABDOMEN_LEFT" },
    });
    const before = await rows(own, apple);
    expect(await merge(apple, own)).toEqual({ moved: 1, joined: 1 });
    expect(await details(own)).toEqual([
      ["d-5", "2 mg", "ABDOMEN_LEFT"],
      ["d-4", "3 mg", "ABDOMEN_LEFT"],
    ]);
    await separate(apple);
    expect(await rows(own, apple)).toEqual(before);
  });

  it("known to the phone only is kept for a dose sent later", async () => {
    const { own, apple } = await pair();
    await merge(apple, own);
    await take(own, ago(2, "08:01"));
    await sync([
      sent(own, "d-2", ago(2, "08:00"), { doseTaken: "2 tablets" }),
      sent(own, "d-1", ago(1, "08:00"), { doseTaken: "3 tablets" }),
    ]);
    await take(own, ago(1, "08:01"));
    expect(await details(own)).toEqual([
      ["d-2", "2 tablets", null],
      ["d-1", "3 tablets", null],
    ]);
    await separate(apple);
    expect(await details(apple)).toEqual([
      ["d-2", "2 tablets", null],
      ["d-1", "3 tablets", null],
    ]);
    expect((await details(own))[0]).toEqual([null, null, null]);
  });

  it.each([false, true])(
    "that differs makes two doses (after the merge: %s)",
    async (after) => {
      const { own, apple } = await pair({ asNeeded: true });
      if (after) await merge(apple, own);
      await take(own, ago(2, "08:00"));
      await prisma().medicationIntakeEvent.updateMany({
        where: { medicationId: own },
        data: { doseTaken: "1 tablet" },
      });
      await sync([
        sent(apple, "d-2", ago(2, "08:03"), { doseTaken: "2 tablets" }),
      ]);
      if (!after) {
        expect(await merge(apple, own)).toEqual({ moved: 1, joined: 0 });
      }
      expect(await details(own)).toEqual([
        [null, "1 tablet", null],
        ["d-2", "2 tablets", null],
      ]);
    },
  );
});

describe("two records of Apple Health", () => {
  it("minutes apart stay two, before and after the merge", async () => {
    const { own, apple } = await pair();
    const both = [ago(2, "07:52"), ago(2, "08:01")] as const;
    await merge(apple, own);
    await sync([sent(own, "a", both[0])]);
    await sync([sent(own, "b", both[1])]);
    expect((await takes(own)).map(([, id]) => id)).toEqual(["a", "b"]);
    await separate(apple);
    expect(await takes(apple)).toEqual([
      [both[0].toISOString(), "a"],
      [both[1].toISOString(), "b"],
    ]);
    expect(await merge(apple, own)).toEqual({ moved: 2, joined: 0 });
  });

  it("for one scheduled time are one dose, edited", async () => {
    const { own, apple } = await pair();
    await merge(apple, own);
    const at8 = { scheduledFor: ago(2, "08:00").toISOString() };
    await sync([sent(own, "a", ago(2, "08:10"), at8)]);
    await sync([sent(own, "b", ago(2, "08:20"), at8)]);
    expect(await takes(own)).toEqual([[ago(2, "08:20").toISOString(), "b"]]);
    await deleteInHealth(["a"]);
    await separate(apple);
    expect(await takes(apple)).toEqual([[ago(2, "08:20").toISOString(), "b"]]);
    expect(await stock(own)).toBe(STOCK);
    expect(await stock(apple)).toBe(STOCK - 1);
  });

  it("of two medications never meet: the second has to choose another", async () => {
    const { own, apple } = await pair();
    const second = await addMedication(USER, {
      name: "Ramipril",
      apple: "hk-2",
    });
    await merge(apple, own);
    expect((await view(second)).data).toMatchObject({
      candidates: [],
      suggestedId: null,
    });
    expect(await postMerge(second, own, { moved: 0, joined: 0 })).toMatchObject(
      { status: 422, code: "medications.merge.target" },
    );
    await separate(apple);
    await merge(second, own);
  });
});

describe("what separating settles", () => {
  it("gives the stock of a dose back that was deleted or skipped meanwhile", async () => {
    const { own, apple } = await pair();
    await sync([
      sent(apple, "d-3", ago(3, "08:04")),
      sent(apple, "d-2", ago(2, "08:04")),
      sent(apple, "d-1", ago(1, "08:04")),
    ]);
    expect(await stock(apple)).toBe(STOCK - 3);
    await merge(apple, own);
    const route =
      await import("@/app/api/medications/[id]/intake/[eventId]/route");
    const [first, , last] = await live(own);
    for (const [row, method, body] of [
      [first!, "DELETE", undefined],
      [last!, "PUT", { skipped: true, takenAt: null }],
    ] as const) {
      const res = await route[method](
        request(method, `/api/medications/${own}/intake/${row.id}`, body),
        { params: Promise.resolve({ id: own, eventId: row.id }) },
      );
      expect(res.status, await res.clone().text()).toBe(200);
    }
    await deleteInHealth(["d-2"]);
    await separate(apple);
    expect((await live(apple)).map((r) => [r.externalId, r.skipped])).toEqual([
      ["d-1", true],
    ]);
    expect(await stock(apple)).toBe(STOCK);
    expect(await stock(own)).toBe(STOCK);
  });

  it("leaves a joined skip deleted that was deleted in Health", async () => {
    const { own, apple } = await pair();
    await take(own, ago(2, "08:15"));
    const at8 = { ...skip, scheduledFor: ago(2, "08:00").toISOString() };
    await sync([sent(apple, "s-2", ago(2, "08:00"), at8)]);
    await merge(apple, own);
    await deleteInHealth(["s-2"]);
    await separate(apple);
    expect(await live(apple)).toEqual([]);
    expect(await takes(own)).toEqual([[ago(2, "08:15").toISOString(), null]]);
  });

  it("gives back what the medication that stays did not store", async () => {
    const { own, apple } = await pair();
    await merge(apple, own);
    await take(own, ago(2, "08:05"));
    const at8 = { ...skip, scheduledFor: ago(2, "08:00").toISOString() };
    expect(await sync([sent(own, "s-2", ago(2, "08:00"), at8)])).toEqual([
      "duplicate",
    ]);
    await prisma().medication.update({
      where: { id: own },
      data: { trackIntake: false },
    });
    expect(await sync([sent(own, "d-1", ago(1, "08:00"))])).toEqual([
      "intake_not_tracked",
    ]);
    await separate(apple);
    expect(
      (await live(apple)).map((r) => [r.externalId, r.skipped]).sort(),
    ).toEqual([
      ["d-1", false],
      ["s-2", true],
    ]);
  });
});

describe("the medication that stays is deleted", () => {
  it("takes the merged one with it, also when it can no longer be separated", async () => {
    const { own, apple } = await pair();
    const token = await endpointToken(apple);
    expect((await view(own)).data.merged).toBeNull();
    await merge(apple, own);
    await prisma().medicationMerge.update({
      where: { medicationId: apple },
      data: { mergedAt: ago(40, "08:00") },
    });
    // What the delete dialog says goes with it.
    expect((await view(own)).data.merged).toMatchObject({
      name: "Ramipril 5 mg",
      separableUntil: null,
    });
    const { DELETE } = await import("@/app/api/medications/[id]/route");
    const res = await DELETE(
      request("DELETE", `/api/medications/${own}`),
      params(own),
    );
    expect(res.status).toBe(200);
    expect(await prisma().medication.count()).toBe(0);
    expect((await ingest(token, "Ramipril", "key-1")).status).toBe(401);
  });
});

describe("who may", () => {
  it("a managed profile's guardian may, an adult's delegate may not", async () => {
    const { createManagedProfile } =
      await import("@/lib/managed-profiles/create");
    const { profile } = await createManagedProfile({
      creatorId: USER,
      displayName: "Managed record",
      dateOfBirth: null,
      locale: "en",
      timezone: "UTC",
    });
    const own = await addMedication(profile.id, { name: "Ramipril" });
    const apple = await addMedication(profile.id, {
      name: "Ramipril",
      apple: "hk-1",
    });
    const session = await signIn(USER);
    await switchSessionTo(session.id, profile.id);
    await merge(apple, own);
    const audit = await prisma().auditLog.findFirstOrThrow({
      where: { action: "medication.merge" },
    });
    expect(audit).toMatchObject({ userId: profile.id, actorUserId: USER });

    await addUser("delegate");
    const mine = await pair();
    const { inviteGrant, acceptGrant } = await import("@/lib/sharing/grants");
    const invited = await inviteGrant({
      grantorId: USER,
      granteeId: "delegate",
      access: "MANAGE",
      scope: null,
    });
    await acceptGrant({ grantId: invited.id, granteeId: "delegate" });
    const theirs = await signIn("delegate");
    await switchSessionTo(theirs.id, USER);
    expect((await view(mine.apple, mine.own)).status).toBe(403);
    expect(
      (await postMerge(mine.apple, mine.own, { moved: 0, joined: 0 })).status,
    ).toBe(403);
  });
});
