/**
 * `POST /api/measurements/batch`: one entry that cannot be written does not
 * take the rest of its page with it (#2174).
 *
 * A page is reconciled in chunk transactions. Two ways one entry can fail:
 *   - its write raises an error: the reconciler catches it under its savepoint
 *     and answers that entry `failed`, the rest of the chunk lands;
 *   - it takes the whole chunk transaction down (here: it ends its own
 *     connection, as a dropped connection or a transaction timeout would):
 *     the chunk is settled again one entry at a time, so only that entry is
 *     answered `failed`.
 * Either way the other 499 entries are answered and stored as without it.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { POST } from "@/app/api/measurements/batch/route";

import { callRoute } from "../../kit/call-route";
import {
  makeSession,
  makeUser,
  type SessionFixture,
} from "../../kit/factories";
import { getPrismaClient, truncateAllTables } from "../setup";

const prisma = getPrismaClient();
const ROUTE = "/api/measurements/batch";
const DAY = 86_400_000;
const POISON = 137;

let auth: SessionFixture;
let userId: string;

function day(i: number): string {
  return new Date(Date.UTC(2025, 0, 1) + i * DAY).toISOString().slice(0, 10);
}

function page(bump: number) {
  return Array.from({ length: 500 }, (_, i) => ({
    hkIdentifier: "HKQuantityTypeIdentifierStepCount",
    value: 3000 + i + bump,
    unit: "count",
    startDate: `${day(i)}T00:00:00.000Z`,
    endDate: `${day(i)}T23:59:59.000Z`,
    externalId: `stats:HKQuantityTypeIdentifierStepCount:${day(i)}`,
  }));
}

async function post(entries: unknown[]) {
  return callRoute<{
    updated: number;
    failed: number;
    entries: Array<{ index: number; status: string; reason?: string }>;
  }>(POST, {
    method: "POST",
    route: ROUTE,
    auth,
    body: { entries, syncTrigger: "backfill" },
  });
}

/** A trigger that refuses, or cuts the connection for, one day's update. */
async function poison(action: "raise" | "terminate") {
  const body =
    action === "raise"
      ? `RAISE EXCEPTION 'poisoned entry';`
      : `PERFORM pg_terminate_backend(pg_backend_pid());`;
  await prisma.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION test_poison_entry() RETURNS trigger AS $fn$
    BEGIN
      IF NEW.external_id = 'stats:HKQuantityTypeIdentifierStepCount:${day(POISON)}'
         AND NEW.value <> OLD.value THEN
        ${body}
      END IF;
      RETURN NEW;
    END $fn$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe(
    `CREATE TRIGGER test_poison_entry BEFORE UPDATE ON measurements
       FOR EACH ROW EXECUTE FUNCTION test_poison_entry()`,
  );
}

beforeEach(async () => {
  await truncateAllTables(prisma);
  const user = await makeUser({ timezone: "UTC" });
  userId = user.id;
  auth = await makeSession(user);
  const first = await post(page(0));
  expect(first.status).toBe(200);
});

afterEach(async () => {
  await prisma.$executeRawUnsafe(
    `DROP TRIGGER IF EXISTS test_poison_entry ON measurements`,
  );
  await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS test_poison_entry()`);
});

async function storedValues() {
  const rows = await prisma.measurement.findMany({
    where: { userId, externalId: { startsWith: "stats:" } },
    orderBy: { measuredAt: "asc" },
    select: { value: true },
  });
  return rows.map((r) => r.value);
}

describe.each(["raise", "terminate"] as const)(
  "one poisoned entry among 499 (%s)",
  (action) => {
    it("answers only that entry failed and writes the other 499", async () => {
      await poison(action);
      const res = await post(page(7));
      expect(res.status).toBe(200);
      const statuses = res.data.entries.map((e) => e.status);
      expect(statuses[POISON]).toBe("failed");
      expect(statuses.filter((s) => s === "updated")).toHaveLength(499);
      expect(res.data.updated).toBe(499);
      expect(res.data.failed).toBe(1);
      const values = await storedValues();
      expect(values[POISON]).toBe(3000 + POISON);
      expect(values.every((v, i) => i === POISON || v === 3000 + i + 7)).toBe(
        true,
      );
    });
  },
);
