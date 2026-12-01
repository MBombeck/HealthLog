/**
 * A cron schedule registered the way the registrars register it produces a
 * job, on a real pg-boss against a real Postgres, and a second start that
 * registers it again neither duplicates the schedule nor its jobs.
 *
 * Every cron job in the tree comes from `createAndSchedule`, and how pg-boss
 * turns a stored schedule into a job is the library's business: up to 12.39 a
 * job per occurrence on its internal send-it queue that a worker forwarded,
 * from 12.40 an insert the cron pass makes itself, keyed on the schedule's
 * `sent_on` cursor. The golden queue-registration file pins what is
 * registered; only this suite sees a registered schedule fire. A library
 * update that changes the sending path again goes red here instead of in a
 * reminder that never arrives.
 *
 * The suite runs on a schema of its own, installed fresh by pg-boss, and
 * drives time with pg-boss's `TestClock`, so a minute cron fires without a
 * minute of waiting and the shared `pgboss` schema is never touched.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { PgBoss, TestClock } from "pg-boss";
import { createAndSchedule } from "@/lib/jobs/reminder/registrar-shared";

const suffix = `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const schema = `pgboss_schedule_${suffix}`;
const queue = `schedule-fires-${suffix}`;
const cron = "* * * * *";

let admin: Client;
const bossErrors: unknown[] = [];

function startBoss(clock: TestClock): Promise<PgBoss> {
  const boss = new PgBoss({
    connectionString: process.env.DATABASE_URL,
    schema,
    clock,
    supervise: false,
  });
  boss.on("error", (err: unknown) => {
    bossErrors.push(err);
  });
  return boss.start();
}

async function storedSchedules() {
  const { rows } = await admin.query<{
    name: string;
    cron: string;
    timezone: string | null;
    sent_on: Date | null;
  }>(
    `SELECT name, cron, timezone, sent_on FROM "${schema}".schedule WHERE name = $1`,
    [queue],
  );
  return rows;
}

async function jobCount(): Promise<number> {
  const { rows } = await admin.query<{ n: string }>(
    `SELECT count(*) AS n FROM "${schema}".job WHERE name = $1`,
    [queue],
  );
  return Number(rows[0].n);
}

beforeAll(async () => {
  admin = new Client({ connectionString: process.env.DATABASE_URL });
  await admin.connect();
}, 30_000);

afterAll(async () => {
  await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await admin?.end();
});

describe("a registrar's cron schedule on pg-boss", () => {
  it("fires on tick, and a second start re-registers without duplicating", async () => {
    // Half a minute past, so the first whole minute is still ahead.
    const clock = new TestClock("2026-12-02T09:00:30Z");

    const first = await startBoss(clock);
    try {
      await createAndSchedule(first, [queue], [[queue, cron]]);

      const stored = await storedSchedules();
      expect(stored).toHaveLength(1);
      expect(stored[0].cron).toBe(cron);
      expect(stored[0].timezone).toBe("Europe/Berlin");
      expect(await jobCount()).toBe(0);

      // To 09:01:30: the cron pass inserts the job for 09:01 itself.
      await clock.tick(60_000);
      expect(await jobCount()).toBe(1);
      const fetched = await first.fetch(queue);
      expect(fetched).toHaveLength(1);
      expect(fetched[0].data).toEqual({});
    } finally {
      await first.stop({ graceful: false });
    }

    const before = await storedSchedules();
    expect(before[0].sent_on).toBeInstanceOf(Date);
    const jobsBefore = await jobCount();

    // The next boot registers the same schedule again, as every worker start
    // does.
    const second = await startBoss(clock);
    try {
      await createAndSchedule(second, [queue], [[queue, cron]]);

      const after = await storedSchedules();
      expect(after).toHaveLength(1);
      // Same definition, so the cursor keeps its place: no occurrence is
      // sent twice and none is skipped.
      expect(after[0].sent_on?.getTime()).toBe(before[0].sent_on?.getTime());
      expect(await jobCount()).toBe(jobsBefore);

      // Two more minutes, to 09:03:30, bring exactly the jobs for 09:02 and
      // 09:03: one each, none twice and none left out across the restart.
      await clock.tick(120_000);
      expect(await jobCount()).toBe(jobsBefore + 2);
      const fetched = await second.fetch(queue, { batchSize: 10 });
      expect(fetched).toHaveLength(2);
    } finally {
      await second.stop({ graceful: false });
    }
    expect(bossErrors).toEqual([]);
  }, 120_000);
});
