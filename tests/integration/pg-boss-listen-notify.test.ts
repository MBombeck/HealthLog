/**
 * Workers wake on NOTIFY, against a real pg-boss on a real Postgres.
 *
 * The worker's pg-boss (`createWorkerBoss`) holds a LISTEN connection and
 * every queue is created with `notify` (`createAndSchedule`), so a send
 * reaches its worker at once and the idle poll is only a backstop. The
 * bindings here poll every twenty seconds, so anything handled within a few
 * seconds was woken, not polled. What this file holds:
 *
 *   - a send wakes an idle worker;
 *   - a backlog that arrived as one NOTIFY drains without waiting a poll per
 *     job (the wake after every run in `createAndWork`);
 *   - with two worker instances a job is handled once, by whichever wins;
 *   - after the LISTEN connection is killed, pg-boss reconnects, picks up
 *     what was sent during the gap, and wakes on the next send again;
 *   - a job inserted without a NOTIFY is still found by the backstop poll.
 */
import { PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { prisma } from "@/lib/db";
import { createWorkerBoss } from "@/lib/jobs/boss-instance";
import { jobDone } from "@/lib/jobs/job-outcome";
import {
  createAndSchedule,
  createAndWork,
} from "@/lib/jobs/reminder/registrar-shared";

const SUFFIX = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const WAKE = `ln-wake-${SUFFIX}`;
const DRAIN = `ln-drain-${SUFFIX}`;
const SHARED = `ln-shared-${SUFFIX}`;
const RECONNECT = `ln-reconnect-${SUFFIX}`;
const BACKSTOP = `ln-backstop-${SUFFIX}`;
const QUEUES = [WAKE, DRAIN, SHARED, RECONNECT, BACKSTOP];

/** Far beyond every wait below: a job handled in time was woken. */
const SLOW_POLL = { pollingIntervalSeconds: 20 } as const;

const handled = new Map<string, string[]>();
const workers: PgBoss[] = [];
let producer: PgBoss;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function startWorker(label: string): Promise<PgBoss> {
  const boss = createWorkerBoss(process.env.DATABASE_URL!);
  boss.on("error", () => undefined);
  await boss.start();
  workers.push(boss);
  await createAndSchedule(boss, QUEUES, []);
  for (const queue of QUEUES) {
    await createAndWork<{ n?: number }>(
      boss,
      queue,
      queue === BACKSTOP
        ? { pollingIntervalSeconds: 1, notifyPollingIntervalSeconds: 2 }
        : SLOW_POLL,
      async (jobs) => {
        for (const job of jobs) {
          const seen = handled.get(job.id) ?? [];
          seen.push(label);
          handled.set(job.id, seen);
        }
        return jobDone({ jobs: jobs.length });
      },
    );
  }
  return boss;
}

async function listenerPids(): Promise<number[]> {
  const rows = await prisma.$queryRaw<Array<{ pid: number }>>`
    SELECT pid FROM pg_stat_activity
    WHERE pid <> pg_backend_pid()
      AND (query ILIKE 'LISTEN %' OR query ILIKE '%pg_listening_channels%')
  `;
  return rows.map((r) => r.pid);
}

async function waitForListeners(count: number): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if ((await listenerPids()).length >= count) return;
    await sleep(100);
  }
  throw new Error(`fewer than ${count} LISTEN connections came up`);
}

async function waitHandled(ids: string[], withinMs: number): Promise<number> {
  const started = Date.now();
  while (Date.now() - started < withinMs) {
    if (ids.every((id) => handled.has(id))) return Date.now() - started;
    await sleep(25);
  }
  const missing = ids.filter((id) => !handled.has(id)).length;
  throw new Error(`${missing} of ${ids.length} jobs not handled in time`);
}

beforeAll(async () => {
  await startWorker("a");
  producer = new PgBoss({
    connectionString: process.env.DATABASE_URL,
    migrate: false,
    schedule: false,
    supervise: false,
  });
  producer.on("error", () => undefined);
  await producer.start();
  await waitForListeners(1);
  // Let the first fetch of every binding pass, so the workers sit in their
  // poll delay when the tests send.
  await sleep(1_500);
}, 120_000);

afterAll(async () => {
  await producer?.stop({ graceful: false, close: true });
  for (const boss of workers) await boss.stop({ graceful: false, close: true });
});

describe("pg-boss LISTEN/NOTIFY", () => {
  it("creates the queues with notify on", async () => {
    const rows = await prisma.$queryRaw<Array<{ notify: boolean }>>`
      SELECT notify FROM pgboss.queue WHERE name = ANY(${QUEUES}::text[])
    `;
    expect(rows).toHaveLength(QUEUES.length);
    expect(rows.every((r) => r.notify)).toBe(true);
  });

  it("wakes an idle worker on send instead of on its next poll", async () => {
    const id = await producer.send(WAKE, {});
    expect(id).toBeTruthy();
    expect(await waitHandled([id!], 3_000)).toBeLessThan(3_000);
  });

  it("drains a backlog that arrived as one NOTIFY", async () => {
    // One insert statement, one NOTIFY, twenty jobs, one slot.
    await producer.insert(
      DRAIN,
      Array.from({ length: 20 }, (_, n) => ({ data: { n } })),
    );
    const rows = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id::text AS id FROM pgboss.job WHERE name = ${DRAIN}
    `;
    expect(rows).toHaveLength(20);
    await waitHandled(
      rows.map((r) => r.id),
      10_000,
    );
  });

  it("hands a job to exactly one of two worker instances", async () => {
    await startWorker("b");
    await waitForListeners(2);
    await sleep(1_500);
    const ids: string[] = [];
    for (let n = 0; n < 6; n++) {
      const id = await producer.send(SHARED, { n });
      ids.push(id!);
    }
    await waitHandled(ids, 5_000);
    for (const id of ids) expect(handled.get(id)).toHaveLength(1);
  });

  it("reconnects after the LISTEN connection drops and covers the gap", async () => {
    const before = await listenerPids();
    expect(before.length).toBeGreaterThan(0);
    await prisma.$queryRaw`
      SELECT pg_terminate_backend(pid) FROM unnest(${before}::int[]) AS pid
    `;
    // Sent while nobody listens: the reconnect's catch-up fetch finds it.
    const duringGap = await producer.send(RECONNECT, { gap: true });
    await waitHandled([duringGap!], 10_000);

    const deadline = Date.now() + 15_000;
    let after: number[] = [];
    while (Date.now() < deadline) {
      after = await listenerPids();
      if (
        after.length >= before.length &&
        after.every((p) => !before.includes(p))
      )
        break;
      await sleep(100);
    }
    expect(after.filter((p) => !before.includes(p)).length).toBe(before.length);
    await sleep(1_500);
    const id = await producer.send(RECONNECT, {});
    await waitHandled([id!], 3_000);
  });

  it("finds a job sent without a NOTIFY on the backstop poll", async () => {
    // A producer whose queue cache says notify is off inserts without
    // pg_notify, the way a lost notification looks to the worker.
    await prisma.$executeRaw`
      UPDATE pgboss.queue SET notify = false WHERE name = ${BACKSTOP}
    `;
    const quiet = new PgBoss({
      connectionString: process.env.DATABASE_URL,
      migrate: false,
      schedule: false,
      supervise: false,
    });
    quiet.on("error", () => undefined);
    await quiet.start();
    try {
      const id = await quiet.send(BACKSTOP, {});
      await waitHandled([id!], 6_000);
    } finally {
      await quiet.stop({ graceful: false, close: true });
      await prisma.$executeRaw`
        UPDATE pgboss.queue SET notify = true WHERE name = ${BACKSTOP}
      `;
    }
  });
});
