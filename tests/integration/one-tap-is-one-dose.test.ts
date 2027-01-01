/**
 * Two taps less than a minute apart are one dose, whatever keys they carry and
 * whichever way they come in; from a full minute on they are two. Two keys in
 * the body, two entries of a batch and two taps in Telegram were two doses a
 * second apart, and so were two taps that arrived at once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.API_TOKEN_HMAC_KEY ??=
  "test-hmac-key-one-tap-one-dose-32-bytes-min-1234567890";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { POST as ingestPOST } from "@/app/api/ingest/medication/route";
import { DELETE as intakeDELETE } from "@/app/api/medications/[id]/intake/[eventId]/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { sessionCookieName } from "@/lib/auth/session-cookie";
import { markMedicationTaken } from "@/lib/telegram-dose-writes";
import { callRoute } from "../kit/call-route";
import {
  at,
  clockOf,
  daily,
  fromLast,
  start,
  type Journey,
} from "../kit/dose-journey";
import { makeToken } from "../kit/factories";
import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const NEEDED = { times: ["09:00"], asNeeded: true as const };
const NOON = "8 14:00";
const after = (seconds: number) => new Date(+at(NOON) + seconds * 1000);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
});
afterEach(() => {
  cookieJar.clear();
  headerJar.clear();
  tokens.clear();
  vi.useRealTimers();
});

/** One token for a journey, so that requests side by side share it. */
const tokens = new Map<string, ReturnType<typeof makeToken>>();
const tokenOf = (j: Journey) => {
  const held = tokens.get(j.user.id);
  const token =
    held ??
    makeToken(j.user, {
      permissions: ["medication:ingest", `medication:${j.medicationId}:ingest`],
    });
  tokens.set(j.user.id, token);
  return token;
};

/**
 * The requests side by side. Who asks is read from jars the calls share, and
 * each puts back what it found: they hold the caller from the start.
 */
async function atOnce(
  j: Journey,
  way: string,
  calls: () => Promise<unknown>[],
) {
  if (way === "token") {
    headerJar.set("authorization", `Bearer ${(await tokenOf(j)).token}`);
  } else {
    cookieJar.set(sessionCookieName(), j.auth.cookie);
  }
  await Promise.all(calls());
}

const post = async (
  j: Journey,
  body: Record<string, unknown>,
  header?: string,
) => {
  const res = await callRoute(intakePOST, {
    method: "POST",
    route: "/api/medications/{id}/intake",
    params: { id: j.medicationId },
    auth: j.auth,
    ...(header && { headers: { "idempotency-key": header } }),
    body: { skipped: false, ...body },
  });
  expect(res.status).toBeLessThan(300);
  return res.data as { id: string; alreadyTaken?: boolean };
};

type Send = (j: Journey, takenAt: Date, key: string) => Promise<unknown>;
const WAYS: { [way: string]: Send } = {
  "page, no key": (j, t) => post(j, { takenAt: t }),
  "page, header key": (j, t, key) => post(j, { takenAt: t }, key),
  "app, body key": (j, t, key) =>
    post(j, { takenAt: t, scheduledFor: t, idempotencyKey: key }),
  extra: (j, t, key) =>
    post(j, { takenAt: t, extraDose: true, idempotencyKey: key }),
  batch: async (j, t, key) => {
    const res = await callRoute(bulkPOST, {
      method: "POST",
      route: "/api/medications/intake/bulk",
      auth: j.auth,
      body: {
        entries: [
          {
            medicationId: j.medicationId,
            skipped: false,
            idempotencyKey: key,
            takenAt: t,
            scheduledFor: t,
          },
        ],
      },
    });
    expect(res.status).toBeLessThan(300);
  },
  telegram: (j, _t, key) =>
    markMedicationTaken(j.user.id, j.medicationId, key, "en", "Europe/Berlin"),
  token: async (j, t, key) => {
    const res = await callRoute(ingestPOST, {
      method: "POST",
      route: "/api/ingest/medication",
      auth: await tokenOf(j),
      body: { medicationName: "Tablet", idempotencyKey: key, takenAt: t },
    });
    expect(res.status).toBeLessThan(300);
  },
};
const WAY_NAMES = Object.keys(WAYS);

const taken = (j: Journey) =>
  prisma.medicationIntakeEvent.count({
    where: {
      medicationId: j.medicationId,
      deletedAt: null,
      takenAt: { gte: after(-600), lt: after(600) },
    },
  });

describe.each(WAY_NAMES)("two taps, %s", (way) => {
  it.each([
    [0, 1],
    [0.001, 1],
    [1, 1],
    [30, 1],
    [59, 1],
    [60, 2],
    [61, 2],
  ])("%s s apart store %s", async (seconds, doses) => {
    const j = await start([NEEDED], []);
    vi.setSystemTime(after(0));
    await WAYS[way]!(j, after(0), "first-tap");
    vi.setSystemTime(after(seconds));
    await WAYS[way]!(j, after(seconds), "second-tap");
    expect(await taken(j)).toBe(doses);
  });

  it("at once store one", async () => {
    const j = await start([NEEDED], []);
    vi.setSystemTime(after(0));
    await atOnce(j, way, () =>
      ["tap-a", "tap-b", "tap-c"].map((key) => WAYS[way]!(j, after(0), key)),
    );
    expect(await taken(j)).toBe(1);
  });
});

it.each(
  WAY_NAMES.filter((way) => way !== "extra").flatMap((a) =>
    WAY_NAMES.filter((b) => b !== "extra" && b !== a).map((b) => [a, b]),
  ),
)("one tap by %s and again by %s is one dose", async (first, second) => {
  const j = await start([NEEDED], []);
  vi.setSystemTime(after(0));
  await WAYS[first!]!(j, after(0), "first-tap");
  vi.setSystemTime(after(20));
  await WAYS[second!]!(j, after(20), "second-tap");
  expect(await taken(j)).toBe(1);
});

// A phone without a net sends its takes in one go.
it.each(
  WAY_NAMES.filter((way) => way !== "telegram" && way !== "page, no key"),
)("three takes of the day that arrive at once are three, %s", async (way) => {
  const j = await start([NEEDED], []);
  const count = () =>
    prisma.medicationIntakeEvent.count({
      where: { medicationId: j.medicationId, deletedAt: null },
    });
  vi.setSystemTime(at("8 20:00"));
  await atOnce(j, way, () =>
    ["8 08:00", "8 12:00", "8 16:00"].map((t) =>
      WAYS[way]!(j, at(t), `offline-${t}`),
    ),
  );
  expect(await count()).toBe(3);
  // One of them again, hours after it was taken.
  await WAYS[way]!(j, new Date(+at("8 12:00") + 20_000), "offline-again");
  expect(await count()).toBe(3);
});

// Both doses of the day were taken in the morning: an extra one answers none.
it.each(
  WAY_NAMES.flatMap((way) =>
    (
      [
        [59.999, 1],
        [60, 2],
        [900, 2],
      ] as const
    ).map(([seconds, doses]) => ({ way, seconds, doses })),
  ),
)(
  "$way, beside planned doses already taken, $seconds s: $doses",
  async ({ way, seconds, doses }) => {
    const j = await start(
      [daily("08:00"), fromLast(7, "09:00")],
      ["1 09:00", "7 08:00", "8 08:00", "8 09:00"],
    );
    for (const [i, t] of [at(NOON), after(seconds)].entries()) {
      vi.setSystemTime(t);
      await WAYS[way]!(j, t, `key-${i}-aaaaaaaa`);
    }
    const stored = await prisma.medicationIntakeEvent.count({
      where: {
        medicationId: j.medicationId,
        deletedAt: null,
        takenAt: { gte: at(NOON) },
      },
    });
    expect(stored).toBe(doses);
  },
);

it("two batch entries less than a minute apart are one, others stay", async () => {
  const j = await start([NEEDED], []);
  vi.setSystemTime(at("8 20:00"));
  const res = await callRoute(bulkPOST, {
    method: "POST",
    route: "/api/medications/intake/bulk",
    auth: j.auth,
    body: {
      entries: [0, 30, 60].map((seconds) => ({
        medicationId: j.medicationId,
        skipped: false,
        idempotencyKey: `entry-${seconds}`,
        takenAt: after(seconds),
        scheduledFor: after(seconds),
      })),
    },
  });
  const { entries } = res.data as {
    entries: Array<{ status: string; takenAt?: string | null }>;
  };
  expect(entries.map((entry) => entry.status)).toEqual([
    "inserted",
    "alreadyTaken",
    "inserted",
  ]);
  expect(entries[1]!.takenAt).toBe(after(0).toISOString());
  expect(await taken(j)).toBe(2);
});

it.each([{}, { idempotencyKey: "two-tablets" }])(
  "another amount within the minute is answered with the recorded one",
  async (key) => {
    const j = await start([NEEDED], []);
    vi.setSystemTime(after(0));
    const first = await post(j, { takenAt: after(0), doseTaken: "1 tablet" });
    vi.setSystemTime(after(20));
    const second = await post(j, {
      takenAt: after(20),
      doseTaken: "2 tablets",
      ...key,
    });
    expect(second).toMatchObject({
      id: first.id,
      alreadyTaken: true,
      doseTaken: "1 tablet",
      takenAt: after(0).toISOString(),
    });
    expect(await taken(j)).toBe(1);
  },
);

it.each(WAY_NAMES)(
  "a take deleted and tapped again is stored, %s",
  async (way) => {
    const j = await start([NEEDED], []);
    vi.setSystemTime(after(0));
    await WAYS[way]!(j, after(0), "first-tap");
    const row = await prisma.medicationIntakeEvent.findFirstOrThrow({
      where: { medicationId: j.medicationId },
    });
    const res = await callRoute(intakeDELETE, {
      method: "DELETE",
      route: "/api/medications/{id}/intake/{eventId}",
      params: { id: j.medicationId, eventId: row.id },
      auth: j.auth,
    });
    expect(res.status).toBeLessThan(300);
    expect(await taken(j)).toBe(0);
    vi.setSystemTime(after(20));
    await WAYS[way]!(j, after(20), "second-tap");
    expect(await taken(j)).toBe(1);
  },
);

describe("the same key in the body is the same dose", () => {
  const forgetAnswers = () => prisma.idempotencyKey.deleteMany();

  it.each([0, 120, 7200])(
    "with a new key in the header %s s later, the kept answer gone",
    async (seconds) => {
      const j = await start([NEEDED], []);
      vi.setSystemTime(after(0));
      const body = { takenAt: after(0), idempotencyKey: "same-dose" };
      const first = await post(j, body, "header-one");
      await forgetAnswers();
      vi.setSystemTime(after(seconds));
      const second = await post(j, body, "header-two");
      expect(second.id).toBe(first.id);
      expect(await taken(j)).toBe(1);
    },
  );

  it("sent again after the skip that held its slot is cleared", async () => {
    const j = await start([daily("14:00")], []);
    await j.skip("8 13:50", NOON);
    const skipped = await prisma.medicationIntakeEvent.findFirstOrThrow({
      where: { medicationId: j.medicationId, skipped: true },
    });
    vi.setSystemTime(after(0));
    const body = {
      takenAt: after(0),
      scheduledFor: at(NOON),
      idempotencyKey: "same-dose",
    };
    await post(j, body, "header-one");
    await forgetAnswers();
    await prisma.medicationIntakeEvent.updateMany({
      where: { id: skipped.id, skipped: true },
      data: { skipped: false },
    });
    vi.setSystemTime(after(7200));
    await post(j, body, "header-two");
    expect(await taken(j)).toBe(1);
  });
});

describe.each(["page", "batch"] as const)("%s, before the dose", (way) => {
  it.each([
    ["6:00:00", 0, "8 20:00"],
    ["6:00:01", 1, "8 13:59"],
  ])("%s ahead", async (_ahead, earlier, slot) => {
    const j = await start([daily("20:00")], []);
    const takenAt = after(-earlier);
    vi.setSystemTime(takenAt);
    if (way === "page") {
      await post(j, { takenAt, scheduledFor: at("8 20:00") });
    } else {
      await callRoute(bulkPOST, {
        method: "POST",
        route: "/api/medications/intake/bulk",
        auth: j.auth,
        body: {
          entries: [
            {
              medicationId: j.medicationId,
              skipped: false,
              idempotencyKey: "early",
              takenAt,
              scheduledFor: at("8 20:00"),
            },
          ],
        },
      });
    }
    const [row, ...others] = await prisma.medicationIntakeEvent.findMany({
      where: { medicationId: j.medicationId, takenAt: { not: null } },
    });
    expect(others).toEqual([]);
    expect(clockOf(row!.scheduledFor)).toBe(slot);
  });
});
