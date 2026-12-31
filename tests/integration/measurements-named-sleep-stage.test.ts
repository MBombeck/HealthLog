/**
 * `POST /api/measurements` with a named `sleepStage`, against real Postgres.
 *
 * A bridge (Tasker, Home Assistant) sends one segment with the stage by name
 * and its narrow `measurements:write` token. What this pins:
 *
 *   - the row is the row the batch route writes for the same segment:
 *     SLEEP_DURATION, minutes, `measuredAt` at the segment's end, the stage;
 *   - re-posting the same segment is one row, whether the bridge sends an id
 *     or not, and whichever of the two routes it used first;
 *   - a corrected start updates the row instead of adding a second one;
 *   - the scoped token's source rule still holds: rows carry EXTERNAL, and a
 *     body naming any source is refused;
 *   - a body the shape does not describe is a 422 with every issue listed;
 *   - a second bridge with its own token never overwrites the first one's
 *     row, and the two bridges' copies of one night read as one night.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

process.env.API_TOKEN_HMAC_KEY ??=
  "test-hmac-key-named-sleep-stage-ingest-32-bytes-min-0123456789";

const { hashToken } = await import("@/lib/auth/hmac");
const { encryptNote } = await import("@/lib/crypto/note-cipher");

const USER_ID = "user-named-sleep-stage";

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

const { POST } = await import("@/app/api/measurements/route");
const { POST: POST_BATCH } = await import("@/app/api/measurements/batch/route");
const { readSleepRows } = await import("@/lib/measurements/list/sleep-nights");
const { reconstructSleepNights } = await import("@/lib/analytics/sleep-night");

let token = "";

beforeEach(async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  await prisma.user.create({
    data: {
      id: USER_ID,
      username: "named-sleep",
      email: "named-sleep@example.test",
      timezone: "UTC",
    },
  });
  token = `hlk_sleepstage_${"0".repeat(48)}`;
  await prisma.apiToken.create({
    data: {
      userId: USER_ID,
      name: "bridge",
      tokenHash: hashToken(token),
      permissions: ["measurements:write"],
    },
  });
  headerJar.set("authorization", `Bearer ${token}`);
});

function post(body: unknown, url = "https://health.example/api/measurements") {
  return new NextRequest(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

const END = new Date(Date.now() - 6 * 3_600_000);
END.setUTCSeconds(0, 0);
const START = new Date(END.getTime() - 42 * 60_000);

function rows() {
  return getPrismaClient().measurement.findMany({
    where: { userId: USER_ID, type: "SLEEP_DURATION" },
    orderBy: { measuredAt: "asc" },
  });
}

type Created = {
  data: {
    id: string;
    status: string;
    type: string;
    value: number;
    unit: string;
    sleepStage: string | null;
    source: string;
    measuredAt: string;
    externalId: string | null;
  };
};

describe("POST /api/measurements — named sleep stage", () => {
  it("stores a start/end segment as the batch route would", async () => {
    const res = await POST(
      post({
        type: "SLEEP_DURATION",
        sleepStage: "REM",
        startDate: START.toISOString(),
        endDate: END.toISOString(),
      }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as Created;
    expect(body.data).toMatchObject({
      status: "inserted",
      type: "SLEEP_DURATION",
      value: 42,
      unit: "minutes",
      sleepStage: "REM",
      source: "EXTERNAL",
      measuredAt: END.toISOString(),
    });
    const [row] = await rows();
    expect(row).toMatchObject({
      value: 42,
      unit: "minutes",
      sleepStage: "REM",
      source: "EXTERNAL",
    });
    expect(row!.measuredAt.toISOString()).toBe(END.toISOString());
    expect(row!.externalId).toBe(
      `sleep-stage:REM:${START.toISOString()}/${END.toISOString()}`,
    );
  });

  it("accepts the end-and-length form and lands on the same row", async () => {
    const first = await POST(
      post({
        type: "SLEEP_DURATION",
        sleepStage: "DEEP",
        measuredAt: END.toISOString(),
        value: 42,
      }),
    );
    expect(first.status).toBe(201);
    const second = await POST(
      post({
        type: "SLEEP_DURATION",
        sleepStage: "DEEP",
        startDate: START.toISOString(),
        endDate: END.toISOString(),
      }),
    );
    expect(second.status).toBe(200);
    expect(((await second.json()) as Created).data.status).toBe("duplicate");
    expect(await rows()).toHaveLength(1);
  });

  it("answers a re-post of the same segment with the stored row, not a second one", async () => {
    const body = {
      type: "SLEEP_DURATION",
      sleepStage: "CORE",
      startDate: START.toISOString(),
      endDate: END.toISOString(),
    };
    const first = (await (await POST(post(body))).json()) as Created;
    const again = await POST(post(body));
    expect(again.status).toBe(200);
    const second = (await again.json()) as Created;
    expect(second.data.status).toBe("duplicate");
    expect(second.data.id).toBe(first.data.id);
    expect(await rows()).toHaveLength(1);
  });

  it("updates the row when the same segment comes back with a corrected start", async () => {
    await POST(
      post({
        type: "SLEEP_DURATION",
        sleepStage: "AWAKE",
        startDate: START.toISOString(),
        endDate: END.toISOString(),
      }),
    );
    const corrected = await POST(
      post({
        type: "SLEEP_DURATION",
        sleepStage: "AWAKE",
        startDate: new Date(START.getTime() + 12 * 60_000).toISOString(),
        endDate: END.toISOString(),
      }),
    );
    expect(corrected.status).toBe(200);
    expect(((await corrected.json()) as Created).data.status).toBe("updated");
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]!.value).toBe(30);
  });

  it("keeps two stages that end at the same instant apart", async () => {
    for (const sleepStage of ["IN_BED", "ASLEEP"]) {
      const res = await POST(
        post({
          type: "SLEEP_DURATION",
          sleepStage,
          startDate: START.toISOString(),
          endDate: END.toISOString(),
        }),
      );
      expect(res.status).toBe(201);
    }
    expect((await rows()).map((r) => r.sleepStage).sort()).toEqual([
      "ASLEEP",
      "IN_BED",
    ]);
  });

  it("dedupes against the batch route: same source, same id, one row", async () => {
    const externalId = "tasker-night-1-rem";
    const viaBatch = await POST_BATCH(
      post(
        {
          entries: [
            {
              hkIdentifier: "HKCategoryTypeIdentifierSleepAnalysis",
              value: 42,
              unit: "min",
              startDate: START.toISOString(),
              endDate: END.toISOString(),
              sleepStage: 5,
              externalId,
            },
          ],
        },
        "https://health.example/api/measurements/batch",
      ),
    );
    expect(viaBatch.status).toBe(200);
    const viaNamed = await POST(
      post({
        type: "SLEEP_DURATION",
        sleepStage: "REM",
        startDate: START.toISOString(),
        endDate: END.toISOString(),
        externalId,
      }),
    );
    expect(viaNamed.status).toBe(200);
    expect(((await viaNamed.json()) as Created).data.status).toBe("duplicate");
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ sleepStage: "REM", source: "EXTERNAL" });
  });

  it("keeps a bridge segment apart from the same reading from Apple Health", async () => {
    // A scoped credential's rows carry their own source (EXTERNAL), so a
    // bridge and the phone reporting the same night are two sources, and
    // the sleep source priority picks one per night. Only MANUAL and
    // APPLE_HEALTH merge as one reading.
    await getPrismaClient().measurement.create({
      data: {
        userId: USER_ID,
        type: "SLEEP_DURATION",
        value: 42,
        unit: "minutes",
        source: "APPLE_HEALTH",
        measuredAt: END,
        sleepStage: "REM",
        externalId: "hk-uuid-1",
      },
    });
    const res = await POST(
      post({
        type: "SLEEP_DURATION",
        sleepStage: "REM",
        startDate: START.toISOString(),
        endDate: END.toISOString(),
      }),
    );
    expect(res.status).toBe(201);
    const all = await rows();
    expect(all.map((r) => r.source).sort()).toEqual([
      "APPLE_HEALTH",
      "EXTERNAL",
    ]);
  });

  it("refuses a body naming MANUAL from the scoped token", async () => {
    const res = await POST(
      post({
        type: "SLEEP_DURATION",
        sleepStage: "REM",
        startDate: START.toISOString(),
        endDate: END.toISOString(),
        source: "MANUAL",
      }),
    );
    expect(res.status).toBe(422);
    expect(await rows()).toHaveLength(0);
  });

  it("refuses APPLE_HEALTH from the scoped token", async () => {
    const res = await POST(
      post({
        type: "SLEEP_DURATION",
        sleepStage: "REM",
        startDate: START.toISOString(),
        endDate: END.toISOString(),
        source: "APPLE_HEALTH",
      }),
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as { meta?: { errorCode?: string } };
    expect(body.meta?.errorCode).toBe(
      "measurement.create.source_not_permitted",
    );
    expect(await rows()).toHaveLength(0);
  });

  it("refuses an unknown stage, a missing end, a mismatched value and an unstable id, listing each", async () => {
    for (const body of [
      {
        type: "SLEEP_DURATION",
        sleepStage: "LIGHT",
        startDate: START.toISOString(),
        endDate: END.toISOString(),
      },
      {
        type: "SLEEP_DURATION",
        sleepStage: "REM",
        startDate: START.toISOString(),
      },
      {
        type: "SLEEP_DURATION",
        sleepStage: "REM",
        startDate: START.toISOString(),
        endDate: END.toISOString(),
        value: 90,
      },
      {
        type: "SLEEP_DURATION",
        sleepStage: "REM",
        startDate: START.toISOString(),
        endDate: END.toISOString(),
        externalId: "0xdeadbeef",
      },
      {
        type: "WEIGHT",
        sleepStage: "REM",
        measuredAt: END.toISOString(),
        value: 70,
      },
    ]) {
      const res = await POST(post(body));
      expect(res.status).toBe(422);
      const parsed = (await res.json()) as {
        details?: { issues: unknown[] };
        meta?: { errorCode?: string };
      };
      expect(parsed.meta?.errorCode).toBe("measurement.create.invalid");
      expect(parsed.details?.issues.length).toBeGreaterThan(0);
    }
    expect(await rows()).toHaveLength(0);
  });

  it("leaves the plain single create untouched", async () => {
    const res = await POST(
      post({
        type: "SLEEP_DURATION",
        value: 420,
        measuredAt: END.toISOString(),
      }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      data: Record<string, unknown>;
    };
    expect(body.data).not.toHaveProperty("status");
    expect(body.data.sleepStage).toBeNull();
  });
});

describe("a segment the person has changed since", () => {
  const segment = {
    type: "SLEEP_DURATION",
    sleepStage: "REM",
    startDate: START.toISOString(),
    endDate: END.toISOString(),
    externalId: "bridge-night-1-rem",
  };

  /** Stored by a bridge, then given a note and another length by hand. */
  async function stored() {
    const first = (await (await POST(post(segment))).json()) as Created;
    await getPrismaClient().measurement.update({
      where: { id: first.data.id },
      data: { notesEncrypted: encryptNote("private note"), value: 37 },
    });
    return first.data.id;
  }

  const echo = (id: string, value: number, status: string) => ({
    id,
    type: "SLEEP_DURATION",
    value,
    unit: "minutes",
    measuredAt: END.toISOString(),
    source: "EXTERNAL",
    notes: null,
    glucoseContext: null,
    deviceType: null,
    sleepStage: "REM",
    externalId: "bridge-night-1-rem",
    status,
  });

  it("comes back to a write-only token as what it sent", async () => {
    const id = await stored();
    const again = await POST(post(segment));
    expect(again.status).toBe(200);
    expect(((await again.json()) as Created).data).toEqual(
      echo(id, 42, "duplicate"),
    );

    const corrected = await POST(
      post({
        ...segment,
        externalId: "bridge-night-1-rem",
        startDate: new Date(START.getTime() + 12 * 60_000).toISOString(),
      }),
    );
    expect(corrected.status).toBe(200);
    const { data } = (await corrected.json()) as Created;
    expect(data).toEqual(echo(id, data.value, data.status));
    expect(data.value).toBe(30);
    expect(JSON.stringify(data)).not.toContain("private note");
  });

  it("comes back to a full token as the stored row", async () => {
    const prisma = getPrismaClient();
    await prisma.apiToken.updateMany({
      data: { permissions: ["*"], expiresAt: new Date("2099-01-01T00:00:00Z") },
    });
    const manual = { ...segment, source: "MANUAL" };
    const first = (await (await POST(post(manual))).json()) as Created;
    await prisma.measurement.update({
      where: { id: first.data.id },
      data: { notesEncrypted: encryptNote("private note") },
    });
    const again = (await (await POST(post(manual))).json()) as Created;
    expect(again.data).toMatchObject({
      id: first.data.id,
      status: "duplicate",
      notes: "private note",
    });
  });
});

describe("two bridges, two tokens", () => {
  const tokenB = `hlk_sleepstageb_${"1".repeat(47)}`;
  let tokenAId = "";
  let tokenBId = "";

  beforeEach(async () => {
    const prisma = getPrismaClient();
    tokenAId = (
      await prisma.apiToken.findFirstOrThrow({
        where: { userId: USER_ID, name: "bridge" },
        select: { id: true },
      })
    ).id;
    tokenBId = (
      await prisma.apiToken.create({
        data: {
          userId: USER_ID,
          name: "second bridge",
          tokenHash: hashToken(tokenB),
          permissions: ["measurements:write"],
        },
        select: { id: true },
      })
    ).id;
  });

  async function as<T>(bearer: string, call: () => Promise<T>): Promise<T> {
    const previous = token;
    token = bearer;
    headerJar.set("authorization", `Bearer ${bearer}`);
    try {
      return await call();
    } finally {
      token = previous;
      headerJar.set("authorization", `Bearer ${previous}`);
    }
  }

  function segment(stage: string, start: Date, end: Date) {
    return {
      type: "SLEEP_DURATION",
      sleepStage: stage,
      startDate: start.toISOString(),
      endDate: end.toISOString(),
    };
  }

  const at = (minutesBeforeEnd: number) =>
    new Date(END.getTime() - minutesBeforeEnd * 60_000);

  it("keeps the first bridge's row when the second ends the same stage at the same instant", async () => {
    const first = await POST(post(segment("CORE", START, END)));
    expect(first.status).toBe(201);
    const second = await as(tokenB, () =>
      POST(post(segment("CORE", at(20), END))),
    );
    expect(second.status).toBe(200);
    expect(((await second.json()) as Created).data.status).toBe("duplicate");
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ value: 42, ingestTokenId: tokenAId });
  });

  it("keeps it through the batch route too", async () => {
    await POST(post(segment("REM", START, END)));
    const res = await as(tokenB, () =>
      POST_BATCH(
        post(
          {
            entries: [
              {
                hkIdentifier: "HKCategoryTypeIdentifierSleepAnalysis",
                value: 20,
                unit: "min",
                startDate: at(20).toISOString(),
                endDate: END.toISOString(),
                sleepStage: 5,
                externalId: "bridge-b-rem-1",
              },
            ],
          },
          "https://health.example/api/measurements/batch",
        ),
      ),
    );
    expect(res.status).toBe(200);
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ value: 42, ingestTokenId: tokenAId });
  });

  it("lets a bridge correct its own row", async () => {
    await POST(post(segment("AWAKE", START, END)));
    const corrected = await POST(post(segment("AWAKE", at(30), END)));
    expect(((await corrected.json()) as Created).data.status).toBe("updated");
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ value: 30, ingestTokenId: tokenAId });
  });

  it("lets the second bridge take over a row whose token was revoked", async () => {
    await POST(post(segment("DEEP", START, END)));
    await getPrismaClient().apiToken.update({
      where: { id: tokenAId },
      data: { revoked: true },
    });
    const res = await as(tokenB, () =>
      POST(post(segment("DEEP", at(30), END))),
    );
    expect(((await res.json()) as Created).data.status).toBe("updated");
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ value: 30, ingestTokenId: tokenBId });
  });

  it("lets the second bridge take over a row whose token has been silent for a week", async () => {
    await POST(post(segment("REM", START, END)));
    // The sign-in stamps `lastUsedAt` after answering; let it land first.
    const prisma = getPrismaClient();
    await vi.waitFor(async () => {
      const t = await prisma.apiToken.findUniqueOrThrow({
        where: { id: tokenAId },
      });
      expect(t.lastUsedAt).not.toBeNull();
    });
    await prisma.apiToken.update({
      where: { id: tokenAId },
      data: { lastUsedAt: new Date(Date.now() - 8 * 24 * 3_600_000) },
    });
    const res = await as(tokenB, () => POST(post(segment("REM", at(30), END))));
    expect(((await res.json()) as Created).data.status).toBe("updated");
    expect((await rows())[0]).toMatchObject({
      value: 30,
      ingestTokenId: tokenBId,
    });
  });

  describe("a stats: day total", () => {
    const day = new Date(Date.now() - 2 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const externalId = `stats:HKQuantityTypeIdentifierStepCount:${day}`;
    const hour = (h: number) =>
      `${day}T${String(h).padStart(2, "0")}:00:00.000Z`;
    const batch = (entry: Record<string, unknown>) =>
      post(
        {
          entries: [
            {
              hkIdentifier: "HKQuantityTypeIdentifierStepCount",
              unit: "count",
              startDate: `${day}T00:00:00.000Z`,
              ...entry,
            },
          ],
        },
        "https://health.example/api/measurements/batch",
      );
    const total = (value: number, endHour: number) =>
      batch({ value, endDate: hour(endHour), externalId });
    const steps = () =>
      getPrismaClient().measurement.findMany({
        where: { userId: USER_ID, type: "ACTIVITY_STEPS" },
      });

    /** A new token under the first one's name: that bridge, reinstalled. */
    async function reinstalledToken() {
      const bearer = `hlk_sleepstagec_${"2".repeat(47)}`;
      const { id } = await getPrismaClient().apiToken.create({
        data: {
          userId: USER_ID,
          name: "Bridge ",
          tokenHash: hashToken(bearer),
          permissions: ["measurements:write"],
        },
        select: { id: true },
      });
      return { bearer, id };
    }

    it("takes the total from a reinstalled bridge's new token at once", async () => {
      expect((await POST_BATCH(total(4_000, 10))).status).toBe(200);
      // The old token is still in place and wrote minutes ago.
      const reinstalled = await reinstalledToken();
      const res = await as(reinstalled.bearer, () =>
        POST_BATCH(total(9_000, 18)),
      );
      expect(res.status).toBe(200);
      const all = await steps();
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({
        value: 9_000,
        ingestTokenId: reinstalled.id,
      });
      expect(all[0]!.measuredAt.toISOString()).toBe(hour(18));
    });

    it("keeps the total when another bridge sends the same day", async () => {
      expect((await POST_BATCH(total(4_000, 10))).status).toBe(200);
      const res = await as(tokenB, () => POST_BATCH(total(9_000, 18)));
      expect(res.status).toBe(200);
      const all = await steps();
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ value: 4_000, ingestTokenId: tokenAId });
    });

    it("never overwrites another bridge's sample at the same instant", async () => {
      expect(
        (
          await POST_BATCH(
            batch({
              value: 400,
              startDate: hour(9),
              endDate: hour(10),
              externalId: "bridge-a-steps-1",
            }),
          )
        ).status,
      ).toBe(200);
      const reinstalled = await reinstalledToken();
      await as(reinstalled.bearer, () => POST_BATCH(total(10_000, 10)));
      const all = await steps();
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({
        value: 400,
        externalId: "bridge-a-steps-1",
        ingestTokenId: tokenAId,
      });
    });
  });

  it("updates a row stored without a token as before", async () => {
    await POST(post(segment("CORE", START, END)));
    await getPrismaClient().measurement.updateMany({
      where: { userId: USER_ID },
      data: { ingestTokenId: null },
    });
    const res = await as(tokenB, () =>
      POST(post(segment("CORE", at(30), END))),
    );
    expect(((await res.json()) as Created).data.status).toBe("updated");
    expect((await rows())[0]).toMatchObject({ value: 30 });
  });

  it("reads the same night from two bridges as one night", async () => {
    // Bridge A: CORE then DEEP, four hours each. Bridge B: the same eight
    // hours with its own boundaries. One writer per night: eight hours.
    const h = (n: number) => at(n * 60);
    for (const [stage, from, to] of [
      ["CORE", 8, 4],
      ["DEEP", 4, 0],
    ] as const) {
      expect((await POST(post(segment(stage, h(from), h(to))))).status).toBe(
        201,
      );
    }
    for (const [stage, from, to] of [
      ["CORE", 8, 6],
      ["DEEP", 6, 2],
      ["CORE", 2, 0],
    ] as const) {
      const res = await as(tokenB, () =>
        POST(post(segment(stage, h(from), h(to)))),
      );
      expect([200, 201]).toContain(res.status);
    }
    const stored = await readSleepRows(USER_ID, h(10), END);
    expect(new Set(stored.map((r) => r.ingestTokenId))).toEqual(
      new Set([tokenAId, tokenBId]),
    );
    const nights = reconstructSleepNights(stored, "UTC");
    expect(nights).toHaveLength(1);
    expect(nights[0]!.asleepMinutes).toBe(480);
  });
});
