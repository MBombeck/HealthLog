/**
 * What a phone is told when its batch meets a busy database, for every route
 * a phone sends batches to (`phone-batch-cases.ts`).
 *
 * The iPhone and the Android app drop what the server answers with a final
 * status and never send it again. A lock wait that ran into the statement
 * timeout used to come back as such an answer, so a confirmed dose or a day's
 * steps were lost. The rule (`isContentRefusal`, `@/lib/prisma-errors`):
 *   - what the database refuses because of the row itself is final, for that
 *     entry alone, and its neighbours land;
 *   - every other failure is answered so that each shipped app sends the
 *     batch again, and the same batch sent again, under the same
 *     Idempotency-Key, stores every entry once.
 *
 * The lock is real: another connection holds the entries' table against
 * writers past a statement timeout of one second. A batch gives up on the
 * first wait: with four entries each waiting its own second it would take
 * four, and with the timeout of production, minutes.
 */
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const TIMEOUT_MS = vi.hoisted(() => {
  // Read once, when `@/lib/db` builds its pool; hoisted above every import.
  process.env.DATABASE_STATEMENT_TIMEOUT_MS = "1000";
  return 1000;
});

import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "@/generated/prisma/client";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";

import { cookieJar, headerJar } from "./mock-next-headers";
import { callRoute } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { PHONE_BATCH_CASES, type PhoneBatchCase } from "./phone-batch-cases";
import { truncateAllTables } from "./setup";

vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/rollups/after-measurement-mutation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/rollups/after-measurement-mutation")
    >();
  return {
    ...actual,
    afterMeasurementMutation: vi.fn(actual.afterMeasurementMutation),
  };
});

/** The other connection: it holds the locks, and is not under the timeout. */
const other = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

/** Keep writers off `table` while `during` runs. */
async function whileLocked<T>(
  table: string,
  during: () => Promise<T>,
): Promise<T> {
  return other.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`LOCK TABLE "${table}" IN SHARE MODE`);
      return during();
    },
    { timeout: 50_000 },
  );
}

/** Make the database refuse entry 1's row with `sqlstate`. */
async function refuseEntryOne(c: PhoneBatchCase, sqlstate: string) {
  await other.$executeRawUnsafe(`
    CREATE FUNCTION test_refuse_entry() RETURNS trigger LANGUAGE plpgsql AS $fn$
    BEGIN
      IF ${c.isEntryOne} THEN
        RAISE EXCEPTION 'refused' USING ERRCODE = '${sqlstate}';
      END IF;
      RETURN NEW;
    END $fn$`);
  await other.$executeRawUnsafe(
    `CREATE TRIGGER test_refuse_entry BEFORE INSERT OR UPDATE ON "${c.table}"
       FOR EACH ROW EXECUTE FUNCTION test_refuse_entry()`,
  );
}

async function allowEntryOne() {
  await other.$executeRawUnsafe(
    `DROP FUNCTION IF EXISTS test_refuse_entry() CASCADE`,
  );
}

async function phone(c: PhoneBatchCase) {
  const user = await makeUser({
    timezone: "UTC",
    gender: "FEMALE",
    modulePreferencesJson: {
      nutrients: true,
      illness: true,
      cycle: true,
      mentalHealth: true,
    },
  });
  const auth = await (c.auth ?? makeSession)(user);
  const body = await c.body(user);
  /** `busy`: the send meets the failure, whose 500 no contract declares. */
  const send = (busy = false) =>
    callRoute(c.handler, {
      method: "POST",
      route: c.route,
      auth,
      headers: { "Idempotency-Key": "phone-batch-key-1" },
      body,
      ...(busy && { contract: { skip: "the generic 500 envelope" } }),
    });
  return { user, send };
}

beforeEach(async () => {
  await allowEntryOne();
  await truncateAllTables(other);
  cookieJar.clear();
  headerJar.clear();
});
afterEach(allowEntryOne);
afterAll(() => other.$disconnect());

function expectSentAgain(
  c: PhoneBatchCase,
  answer: { status: number; data: unknown },
) {
  if (c.transient === "5xx") {
    expect(answer.status).toBeGreaterThanOrEqual(500);
    return;
  }
  expect(answer.status).toBe(200);
  const answers = c.answers(answer.data as never);
  expect(answers).toHaveLength(c.entries);
  for (const entry of answers) expect(entry).toMatchObject(c.transient);
}

describe.each(PHONE_BATCH_CASES)("$name", (c) => {
  it("is sent again after a lock timeout, and stored once", async () => {
    const { user, send } = await phone(c);
    const started = Date.now();
    const waited = await whileLocked(c.table, () => send(true));
    const took = Date.now() - started;
    expectSentAgain(c, waited);
    expect(took).toBeGreaterThanOrEqual(TIMEOUT_MS);
    if (c.entries > 1) expect(took).toBeLessThan(3 * TIMEOUT_MS);
    expect(await c.stored(user.id)).toBe(0);

    expect((await send()).status).toBeLessThan(300);
    expect(await c.stored(user.id)).toBe(c.entries);
    // The answer was lost on the way: the app sends it once more.
    expect((await send()).status).toBeLessThan(300);
    expect(await c.stored(user.id)).toBe(c.entries);
  });

  it("is sent again after a deadlock on one entry, and stored once", async () => {
    const { user, send } = await phone(c);
    await refuseEntryOne(c, "40P01");
    const failed = await send(true);
    if (c.transient === "5xx") {
      expect(failed.status).toBeGreaterThanOrEqual(500);
    } else {
      expect(c.answers(failed.data as never)[1]).toMatchObject(c.transient);
    }
    await allowEntryOne();
    expect((await send()).status).toBeLessThan(300);
    expect(await c.stored(user.id)).toBe(c.entries);
  });

  if (c.refused) {
    it("leaves out only the entry whose row the database refuses", async () => {
      const { user, send } = await phone(c);
      await refuseEntryOne(c, "23514");
      const answer = await send();
      expect(answer.status).toBe(200);
      const answers = c.answers(answer.data as never);
      expect(answers[1]).toMatchObject(c.refused!);
      expect(await c.stored(user.id)).toBe(c.entries - 1);
    });
  }
});

describe("a Health Connect batch that fails half way", () => {
  it("recomputes the days of what had landed", async () => {
    const steps = PHONE_BATCH_CASES.find((c) => c.name.endsWith("day totals"))!;
    const { user, send } = await phone({
      ...steps,
      body: async (forUser) => ({
        ...((await steps.body(forUser)) as object),
        records: [
          {
            id: "00000009-aaaa-4bbb-8ccc-000000000009",
            type: "WeightRecord",
            time: "2026-11-02T06:00:00.000Z",
            zoneOffsetSeconds: 0,
            fields: { weight: 71_000 },
          },
        ],
      }),
    });
    await refuseEntryOne(steps, "40P01");
    vi.mocked(afterMeasurementMutation).mockClear();
    expect((await send(true)).status).toBe(500);
    // Sent again, the weight reads `unchanged`: this is its only chance.
    expect(afterMeasurementMutation).toHaveBeenCalledWith(
      user.id,
      expect.arrayContaining([expect.objectContaining({ type: "WEIGHT" })]),
      { source: "sync" },
    );
  });
});

describe("a dose without a key of its own", () => {
  it("is stored once when its batch is sent again", async () => {
    const intakes = PHONE_BATCH_CASES.find((c) => c.table.includes("intake"))!;
    const { user, send } = await phone({
      ...intakes,
      body: async (forUser) => {
        const { entries } = (await intakes.body(forUser)) as {
          entries: Array<Record<string, unknown>>;
        };
        return {
          entries: entries.map(({ idempotencyKey: _key, ...entry }) => entry),
        };
      },
    });
    const second = "NEW.taken_at = '2026-11-02 07:00:00'";
    await refuseEntryOne({ ...intakes, isEntryOne: second }, "40P01");
    expect((await send(true)).status).toBe(500);
    expect(await intakes.stored(user.id)).toBe(1);
    await allowEntryOne();
    expect((await send()).status).toBe(200);
    expect(await intakes.stored(user.id)).toBe(4);
  });
});
