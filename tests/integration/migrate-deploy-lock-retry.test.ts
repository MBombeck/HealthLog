/**
 * The boot's `migrate deploy` (`scripts/migrate-deploy.mjs`) against the real
 * Prisma CLI and Postgres: migration 0412's lock wait, and the retry after it.
 *
 * Runs 0412's own text (its ten-second timeout cut to one) in a schema of its
 * own, on a minimal `measurements` table, while another session holds the
 * lock an anti-wraparound autovacuum would hold. Prisma runs a migration file
 * statement by statement, so this is the only place the timeout and the
 * all-or-nothing `DO` block are proven the way they will run on a host; a
 * multi-statement `pg` query is one implicit transaction and would prove both
 * even for a file that cannot deliver them.
 */
import { spawn } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, connect as dial, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FAILED_MIGRATION_EXIT,
  PRISMA_MIGRATE_LOCK,
  precheckFailedMigration,
} from "../../scripts/migrate-deploy.mjs";
import { migrationState } from "../../scripts/pending-migrations.mjs";

const SCHEMA = "lock_retry_probe";
const NAME = "0412_measurement_hot_updates";
const ROOT = process.cwd();

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
  const db = await connect();
  await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db.end();
});

function baseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set for the integration run");
  return url;
}

function probeUrl(): string {
  const url = new URL(baseUrl());
  url.searchParams.set("schema", SCHEMA);
  return url.toString();
}

async function connect(): Promise<Client> {
  const url = new URL(baseUrl());
  url.searchParams.delete("schema");
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  return client;
}

/**
 * A migrations directory whose first migration creates the probe table
 * (Prisma will not migrate a schema it did not build) and is applied here.
 */
async function migrationsDir(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "hl-lock-retry-"));
  dirs.push(dir);
  writeFileSync(
    join(dir, "schema.prisma"),
    'datasource db {\n  provider = "postgresql"\n}\n',
  );
  mkdirSync(join(dir, "migrations", "0001_probe_table"), { recursive: true });
  cpSync(
    join(ROOT, "prisma", "migrations", "migration_lock.toml"),
    join(dir, "migrations", "migration_lock.toml"),
  );
  writeFileSync(
    join(dir, "migrations", "0001_probe_table", "migration.sql"),
    `CREATE TABLE "measurements" (
       "id" integer PRIMARY KEY, "value" integer,
       "updated_at" timestamp(3), "sync_version" integer);`,
  );
  const setup = await migrateDeploy(dir);
  expect(setup.code, setup.stderr).toBe(0);
  return dir;
}

/** Add 0412's own text, its timeout cut to one second, optionally unmarked. */
function add0412(dir: string, { marked }: { marked: boolean }): void {
  const original = readFileSync(
    join(ROOT, "prisma", "migrations", NAME, "migration.sql"),
    "utf8",
  );
  let sql = original.replace("'lock_timeout', '10s'", "'lock_timeout', '1s'");
  expect(
    sql,
    "0412 still sets its timeout the way this test shortens it",
  ).not.toBe(original);
  if (!marked) sql = sql.replace(/^-- @retry-on-lock-timeout\n/m, "");
  mkdirSync(join(dir, "migrations", NAME), { recursive: true });
  writeFileSync(join(dir, "migrations", NAME, "migration.sql"), sql);
}

function migrateDeploy(
  dir: string,
  url = probeUrl(),
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        join(ROOT, "scripts", "migrate-deploy.mjs"),
        "--schema",
        join(dir, "schema.prisma"),
      ],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          DATABASE_URL: url,
          HEALTHLOG_PRISMA_CLI: join(
            ROOT,
            "node_modules",
            "prisma",
            "build",
            "index.js",
          ),
          HEALTHLOG_MIGRATIONS_DIR: join(dir, "migrations"),
          HEALTHLOG_MIGRATE_LOCK_RETRY_DELAYS: "2,2,2",
        },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

/** Hold what an anti-wraparound autovacuum holds on the probe table. */
async function holdLock(): Promise<Client> {
  const holder = await connect();
  await holder.query("BEGIN");
  await holder.query(
    `LOCK TABLE ${SCHEMA}.measurements IN SHARE UPDATE EXCLUSIVE MODE`,
  );
  return holder;
}

/** Sessions of this database queued behind a lock, other than the holder. */
async function lockWaiters(db: Client, holderPid: number): Promise<number> {
  const { rows } = await db.query<{ n: string }>(
    `SELECT count(*) AS n FROM pg_stat_activity
      WHERE datname = current_database()
        AND wait_event_type = 'Lock'
        AND pid <> $1`,
    [holderPid],
  );
  return Number(rows[0]?.n ?? 0);
}

/**
 * Let go of the held lock once a migration attempt has queued behind it and
 * given up. Resolves false when no attempt queued within the budget, so the
 * test reports that instead of passing on a run that never met the lock.
 */
async function releaseAfterFirstTimeout(holder: Client): Promise<boolean> {
  const { rows } = await holder.query<{ pid: number }>(
    "SELECT pg_backend_pid() AS pid",
  );
  const holderPid = rows[0].pid;
  const watcher = await connect();
  const until = async (predicate: (n: number) => boolean) => {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (predicate(await lockWaiters(watcher, holderPid))) return true;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return false;
  };
  try {
    const queued = await until((n) => n > 0);
    if (queued) await until((n) => n === 0);
    await holder.query("ROLLBACK");
    return queued;
  } finally {
    await watcher.end();
  }
}

async function state(db: Client) {
  const rows = await db.query(
    `SELECT migration_name, finished_at IS NOT NULL AS finished,
            rolled_back_at IS NOT NULL AS rolled_back, logs
       FROM ${SCHEMA}._prisma_migrations ORDER BY started_at`,
  );
  const trigger = await db.query(
    `SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND t.tgname = 'measurements_noop_update_keeps_stamps'`,
    [SCHEMA],
  );
  const options = await db.query(
    `SELECT c.reloptions FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = 'measurements'`,
    [SCHEMA],
  );
  return {
    migrations: rows.rows,
    trigger: trigger.rowCount === 1,
    reloptions: (options.rows[0]?.reloptions ?? []) as string[],
  };
}

beforeEach(async () => {
  const db = await connect();
  await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await db.end();
});

describe("migration 0412 under a held lock", () => {
  it("gives up within its timeout, changes nothing, and the boot retries it", async () => {
    const dir = await migrationsDir();
    add0412(dir, { marked: true });
    const holder = await holdLock();
    // The first attempt meets the lock; the holder lets go during the backoff.
    // The release follows the migration rather than a clock: it waits until
    // the first attempt is seen queued behind the lock and then gone again
    // (its one-second timeout fired), and lets go before the retry. A fixed
    // delay raced the CLI's own start-up, which on a loaded runner outlasted
    // the delay, so the first attempt found the lock already free.
    const released = releaseAfterFirstTimeout(holder);
    const startedAt = Date.now();
    const result = await migrateDeploy(dir);
    const releasedInTime = await released;
    await holder.query("ROLLBACK").catch(() => {});
    await holder.end();

    expect(
      releasedInTime,
      "the first attempt never queued behind the held lock",
    ).toBe(true);

    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain("Database error code: 55P03");
    expect(result.stdout).toContain(
      `migration ${NAME} timed out waiting for a lock (55P03)`,
    );
    expect(Date.now() - startedAt).toBeLessThan(45_000);

    const db = await connect();
    const after = await state(db);
    await db.end();
    expect(
      after.migrations.map((m) => [
        m.migration_name,
        m.finished,
        m.rolled_back,
      ]),
    ).toEqual([
      ["0001_probe_table", true, false],
      [NAME, false, true],
      [NAME, true, false],
    ]);
    expect(after.trigger).toBe(true);
    expect(after.reloptions).toContain("fillfactor=85");
  }, 90_000);

  it("leaves nothing half-applied, stays fatal unmarked, and a later boot recovers", async () => {
    const dir = await migrationsDir();
    add0412(dir, { marked: false });
    const holder = await holdLock();
    let result;
    try {
      result = await migrateDeploy(dir);
    } finally {
      await holder.query("ROLLBACK").catch(() => {});
      await holder.end();
    }
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("not marked safe to re-run");

    const db = await connect();
    const failed = await state(db);
    // The lock-taking statements rolled back as one: no trigger, no options.
    expect(failed.trigger).toBe(false);
    expect(failed.reloptions).toEqual([]);
    expect(failed.migrations).toHaveLength(2);
    expect(failed.migrations[1]).toMatchObject({
      migration_name: NAME,
      finished: false,
      rolled_back: false,
    });
    expect(failed.migrations[1].logs).toContain("Database error code: 55P03");

    // The next image ships the marked file; its boot meets P3009 and reads
    // the cause from the stored row.
    add0412(dir, { marked: true });
    const recovered = await migrateDeploy(dir);
    expect(recovered.code, recovered.stderr).toBe(0);
    expect(recovered.stderr).toContain("P3009");
    const after = await state(db);
    await db.end();
    expect(after.trigger).toBe(true);
    expect(after.migrations.at(-1)).toMatchObject({
      finished: true,
      rolled_back: false,
    });
  }, 90_000);
});

/** `migrate-deploy.mjs --precheck`, the step the entrypoint runs before the dump. */
function precheck(
  dir: string,
  url = probeUrl(),
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        join(ROOT, "scripts", "migrate-deploy.mjs"),
        "--precheck",
        "--schema",
        join(dir, "schema.prisma"),
      ],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          DATABASE_URL: url,
          HEALTHLOG_PRISMA_CLI: join(
            ROOT,
            "node_modules",
            "prisma",
            "build",
            "index.js",
          ),
          HEALTHLOG_MIGRATIONS_DIR: join(dir, "migrations"),
        },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

/** A failed 0412 on record: unmarked, it timed out on a held lock. */
async function failedOnRecord(dir: string): Promise<void> {
  add0412(dir, { marked: false });
  const holder = await holdLock();
  try {
    const failed = await migrateDeploy(dir);
    expect(failed.code).not.toBe(0);
  } finally {
    await holder.query("ROLLBACK").catch(() => {});
    await holder.end();
  }
}

describe("a failed migration found at boot (P3009)", () => {
  it("is marked rolled back once before the dump when it is marked safe and its log shows a lock timeout", async () => {
    const dir = await migrationsDir();
    await failedOnRecord(dir);
    add0412(dir, { marked: true });

    const result = await precheck(dir);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("marking it rolled back, once");

    const db = await connect();
    const after = await state(db);
    await db.end();
    expect(after.migrations.at(-1)).toMatchObject({
      migration_name: NAME,
      rolled_back: true,
    });
    // Nothing failed is left on record, so the deploy that follows applies it.
    const deploy = await migrateDeploy(dir);
    expect(deploy.code, deploy.stderr).toBe(0);
    expect(deploy.stderr).not.toContain("P3009");
  }, 90_000);

  it("heals a run that was interrupted and left no log", async () => {
    const dir = await migrationsDir();
    await failedOnRecord(dir);
    const db = await connect();
    await db.query(
      `UPDATE ${SCHEMA}._prisma_migrations SET logs = NULL WHERE migration_name = $1`,
      [NAME],
    );
    await db.end();
    add0412(dir, { marked: true });

    const result = await precheck(dir);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("was interrupted before it finished");
  }, 90_000);

  it("heals the row a stopped container leaves: started, never finished, empty log", async () => {
    const dir = await migrationsDir();
    add0412(dir, { marked: true });
    const db = await connect();
    await db.query(
      `INSERT INTO ${SCHEMA}._prisma_migrations
         (id, checksum, migration_name, started_at, finished_at, rolled_back_at, logs, applied_steps_count)
       VALUES (gen_random_uuid()::text, 'x', $1, now(), NULL, NULL, '', 0)`,
      [NAME],
    );
    await db.end();

    const result = await precheck(dir);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toContain("was interrupted before it finished");
    const deploy = await migrateDeploy(dir);
    expect(deploy.code, deploy.stderr).toBe(0);
  }, 90_000);

  it("stops with exit 4, the cause and the command when the migration is not marked", async () => {
    const dir = await migrationsDir();
    await failedOnRecord(dir);

    const result = await precheck(dir);
    expect(result.code).toBe(4);
    expect(result.stderr).toContain(`migration ${NAME} failed`);
    expect(result.stderr).toContain("55P03");
    expect(result.stderr).toContain(`migrate resolve --rolled-back ${NAME}`);
    expect(result.stderr).toContain("docs/ops/deploy.md");

    const db = await connect();
    const after = await state(db);
    await db.end();
    expect(after.migrations.at(-1)).toMatchObject({ rolled_back: false });
  }, 90_000);

  it("does not mark it a second time", async () => {
    const dir = await migrationsDir();
    await failedOnRecord(dir);
    const db = await connect();
    await db.query(
      `INSERT INTO ${SCHEMA}._prisma_migrations
         (id, checksum, migration_name, started_at, rolled_back_at, applied_steps_count)
       VALUES (gen_random_uuid()::text, 'x', $1, now(), now(), 0)`,
      [NAME],
    );
    await db.end();
    add0412(dir, { marked: true });

    const result = await precheck(dir);
    expect(result.code).toBe(4);
    expect(result.stderr).toContain("already marked rolled back");
  }, 90_000);

  it("waits for a migration another start is running and clears nothing", async () => {
    // Web and worker start from one image at once. The first is applying a
    // migration (started, not finished, no log yet: what an interrupted run
    // leaves too) when the second reaches its check.
    const dir = await migrationsDir();
    const slow = "0002_slow_probe";
    mkdirSync(join(dir, "migrations", slow), { recursive: true });
    writeFileSync(
      join(dir, "migrations", slow, "migration.sql"),
      "-- @retry-on-lock-timeout\nSELECT pg_sleep(4);\n",
    );
    const first = migrateDeploy(dir);
    const db = await connect();
    try {
      const deadline = Date.now() + 30_000;
      for (;;) {
        const running = await db
          .query(
            `SELECT 1 FROM ${SCHEMA}._prisma_migrations
              WHERE migration_name = $1 AND finished_at IS NULL`,
            [slow],
          )
          .catch(() => ({ rowCount: 0 }));
        if (running.rowCount) break;
        if (Date.now() > deadline) throw new Error(`${slow} never started`);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }

      const second = await precheck(dir);
      const firstResult = await first;
      expect(firstResult.code, firstResult.stderr).toBe(0);
      expect(second.code, second.stderr).toBe(0);
      expect(second.stdout).toContain("another start is migrating");
      expect(second.stdout).not.toContain("marking it rolled back");

      const { rows } = await db.query(
        `SELECT finished_at IS NOT NULL AS finished,
                rolled_back_at IS NOT NULL AS rolled_back
           FROM ${SCHEMA}._prisma_migrations WHERE migration_name = $1`,
        [slow],
      );
      expect(rows).toEqual([{ finished: true, rolled_back: false }]);
    } finally {
      await db.end();
    }
  }, 90_000);

  it("stops with exit 4 instead of waiting forever on a lock nobody releases", async () => {
    // A connection that is gone but not yet reaped holds the lock the way a
    // killed container's session does: it never lets go.
    const holder = await connect();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await holder.query("SELECT pg_advisory_lock($1)", [PRISMA_MIGRATE_LOCK]);
      const started = Date.now();
      const code = await precheckFailedMigration({
        connectionString: probeUrl(),
        lockWaitMs: 1_500,
        lockPollMs: 100,
      });
      expect(code).toBe(FAILED_MIGRATION_EXIT);
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(error.mock.calls.flat().join("\n")).toContain(
        "The migration lock is held",
      );
    } finally {
      error.mockRestore();
      log.mockRestore();
      await holder.end();
    }
  }, 30_000);

  it("does nothing when no migration failed", async () => {
    const dir = await migrationsDir();
    const result = await precheck(dir);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toBe("");
  }, 90_000);

  it("does not wait for a lock left behind when every migration is applied", async () => {
    // Behind a transaction pooler the session of a stopped container stays
    // open and keeps Prisma's lock.
    const dir = await migrationsDir();
    const holder = await connect();
    try {
      await holder.query("SELECT pg_advisory_lock($1)", [PRISMA_MIGRATE_LOCK]);
      const checked = await precheck(dir);
      expect(checked.code, checked.stderr).toBe(0);
      expect(checked.stdout).toBe("");
      const deployed = await migrateDeploy(dir);
      expect(deployed.code, deployed.stderr).toBe(0);
      expect(deployed.stdout).toContain("skipped prisma migrate deploy");
      expect(deployed.stdout).not.toContain("migrations found");
    } finally {
      await holder.end();
    }
  }, 90_000);

  it("still deploys when a migration is pending beside applied ones", async () => {
    const dir = await migrationsDir();
    add0412(dir, { marked: true });
    const deployed = await migrateDeploy(dir);
    expect(deployed.code, deployed.stderr).toBe(0);
    const db = await connect();
    try {
      expect((await state(db)).migrations).toContainEqual(
        expect.objectContaining({ migration_name: NAME, finished: true }),
      );
    } finally {
      await db.end();
    }
  }, 90_000);
});

describe("skipping the deploy", () => {
  const SKIPPED = "skipped prisma migrate deploy";
  const PROBE = "0001_probe_table";
  const TABLE = `${SCHEMA}._prisma_migrations`;

  /** Prisma's own answer, without the wrapper. */
  function bareDeploy(dir: string): Promise<{ code: number; output: string }> {
    return new Promise((resolve) => {
      const child = spawn(
        process.execPath,
        [
          join(ROOT, "node_modules", "prisma", "build", "index.js"),
          "migrate",
          "deploy",
          "--schema",
          join(dir, "schema.prisma"),
        ],
        { cwd: ROOT, env: { ...process.env, DATABASE_URL: probeUrl() } },
      );
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
      child.on("close", (code) => resolve({ code: code ?? 1, output }));
    });
  }

  /** Runs the statements on the probe database. */
  async function sql(...statements: string[]): Promise<void> {
    const db = await connect();
    try {
      for (const statement of statements) await db.query(statement);
    } finally {
      await db.end();
    }
  }

  /** A second row for the probe migration, finished or not, rolled back or not. */
  const secondRow = (finished: string, rolledBack: string) =>
    `INSERT INTO ${TABLE} (id, checksum, migration_name, started_at, finished_at, rolled_back_at, applied_steps_count)
     SELECT 'second', checksum, migration_name, now(), ${finished}, ${rolledBack}, 0 FROM ${TABLE} WHERE migration_name = '${PROBE}'`;

  it("does not skip a failed row beside a finished one, which Prisma refuses", async () => {
    const dir = await migrationsDir();
    await sql(secondRow("NULL", "NULL"));
    const bare = await bareDeploy(dir);
    expect(bare.code).not.toBe(0);
    expect(bare.output).toContain("P3009");
    const run = await migrateDeploy(dir);
    expect(run.stdout).not.toContain(SKIPPED);
    expect(run.code).not.toBe(0);
  }, 90_000);

  it("skips a finished row beside a rolled-back one, as Prisma has nothing to do", async () => {
    const dir = await migrationsDir();
    await sql(secondRow("NULL", "now()"));
    const bare = await bareDeploy(dir);
    expect(bare.code, bare.output).toBe(0);
    expect(bare.output).toContain("No pending migrations");
    expect((await migrateDeploy(dir)).stdout).toContain(SKIPPED);
  }, 90_000);

  it("deploys a migration whose only row is rolled back", async () => {
    const dir = await migrationsDir();
    await sql(
      `UPDATE ${TABLE} SET rolled_back_at = now(), finished_at = NULL`,
      `DROP TABLE ${SCHEMA}.measurements`,
    );
    const run = await migrateDeploy(dir);
    expect(run.code, run.stderr).toBe(0);
    expect(run.stdout).not.toContain(SKIPPED);
    await sql(`SELECT 1 FROM ${SCHEMA}.measurements`);
  }, 90_000);

  it("skips on a database a newer image migrated, as Prisma has nothing to do", async () => {
    const dir = await migrationsDir();
    await sql(
      `INSERT INTO ${TABLE} (id, checksum, migration_name, started_at, finished_at, applied_steps_count)
       VALUES ('newer', 'x', '9999_from_a_newer_image', now(), now(), 1)`,
    );
    const bare = await bareDeploy(dir);
    expect(bare.code, bare.output).toBe(0);
    expect((await migrateDeploy(dir)).stdout).toContain(SKIPPED);
  }, 90_000);

  it("leaves a database without a migrations table to Prisma, empty or not", async () => {
    const dir = await migrationsDir();
    await sql(`DROP TABLE ${TABLE}`);
    const bare = await bareDeploy(dir);
    const withTables = await migrateDeploy(dir);
    expect(withTables.stdout).not.toContain(SKIPPED);
    expect(withTables.code).toBe(bare.code);
    expect(withTables.code).not.toBe(0);

    await sql(`DROP SCHEMA ${SCHEMA} CASCADE`);
    const empty = await migrateDeploy(dir);
    expect(empty.code, empty.stderr).toBe(0);
    expect(empty.stdout).not.toContain(SKIPPED);
    await sql(`SELECT 1 FROM ${SCHEMA}.measurements`);
  }, 90_000);

  it("still names an invalid index", async () => {
    const dir = await migrationsDir();
    await sql(
      `INSERT INTO ${SCHEMA}.measurements (id, value) VALUES (1, 7), (2, 7)`,
    );
    await expect(
      sql(
        `CREATE UNIQUE INDEX CONCURRENTLY probe_invalid ON ${SCHEMA}.measurements (value)`,
      ),
    ).rejects.toThrow();
    const run = await migrateDeploy(dir);
    expect(run.stdout).toContain(SKIPPED);
    expect(run.stderr).toContain("index probe_invalid is INVALID");
  }, 90_000);

  it("skips when an applied file was edited later, as Prisma goes on too", async () => {
    const dir = await migrationsDir();
    await sql(`UPDATE ${TABLE} SET checksum = 'other'`);
    const bare = await bareDeploy(dir);
    expect(bare.code, bare.output).toBe(0);
    expect((await migrateDeploy(dir)).stdout).toContain(SKIPPED);
  }, 90_000);

  it("leaves a folder without its file, and an image without migrations, to Prisma", async () => {
    const dir = await migrationsDir();
    mkdirSync(join(dir, "migrations", "0002_no_file"));
    const bare = await bareDeploy(dir);
    expect(bare.output).toContain("P3015");
    const noFile = await migrateDeploy(dir);
    expect(noFile.stdout).not.toContain(SKIPPED);
    expect(noFile.code).toBe(bare.code);

    rmSync(join(dir, "migrations"), { recursive: true });
    mkdirSync(join(dir, "migrations"));
    expect((await migrateDeploy(dir)).stdout).not.toContain(SKIPPED);
  }, 90_000);

  it("leaves a migrations table it cannot read to Prisma", async () => {
    const dir = await migrationsDir();
    await sql(`ALTER TABLE ${TABLE} RENAME COLUMN finished_at TO done_at`);
    const bare = await bareDeploy(dir);
    const run = await migrateDeploy(dir);
    expect(run.stdout).not.toContain(SKIPPED);
    expect(run.code).toBe(bare.code);
    expect(run.code).not.toBe(0);
  }, 90_000);

  /**
   * A proxy in front of the test database. `on` sees every chunk a client
   * sends and says what becomes of its connection.
   */
  async function proxied(
    on: (chunk: string) => "pass" | "cut" | "stall" | "refuse",
    run: (url: string) => Promise<void>,
  ): Promise<void> {
    const database = new URL(probeUrl());
    const sockets = new Set<Socket>();
    const server = createServer((client) => {
      const upstream = dial(
        Number(database.port || 5432),
        database.hostname.replace(/^\[|\]$/g, ""),
      );
      let stalled = false;
      for (const socket of [client, upstream]) {
        sockets.add(socket);
        socket.on("error", () => {});
      }
      client.on("close", () => upstream.destroy());
      upstream.on("close", () => client.destroy());
      upstream.on("data", (chunk) => {
        if (!stalled) client.write(chunk);
      });
      client.on("data", (chunk) => {
        const verdict = stalled ? "stall" : on(chunk.toString("latin1"));
        if (verdict === "pass") upstream.write(chunk);
        else if (verdict === "stall") stalled = true;
        else if (verdict === "cut") client.destroy();
        else {
          const fields =
            "SFATAL\0C08P01\0Munsupported startup parameter: statement_timeout\0\0";
          const head = Buffer.alloc(5);
          head.write("E");
          head.writeInt32BE(fields.length + 4, 1);
          client.end(Buffer.concat([head, Buffer.from(fields)]));
        }
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const target = new URL(database);
    target.hostname = "127.0.0.1";
    target.port = String(address.port);
    try {
      await run(target.toString());
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  }

  const CHECK = "BEGIN READ ONLY";
  const LOCK = "pg_try_advisory_xact_lock";

  for (const [what, needle] of [
    ["the check", CHECK],
    ["the lock queries", LOCK],
  ]) {
    it(`starts and deploys when the connection is lost during ${what}`, async () => {
      const dir = await migrationsDir();
      add0412(dir, { marked: true });
      let cuts = 0;
      await proxied(
        (chunk) => {
          if (!chunk.includes(needle)) return "pass";
          cuts++;
          return "cut";
        },
        async (url) => {
          const checked = await precheck(dir, url);
          expect(checked.code, checked.stderr).toBe(0);
          const run = await migrateDeploy(dir, url);
          expect(run.code, run.stderr).toBe(0);
          expect(run.stdout).not.toContain(SKIPPED);
        },
      );
      expect(cuts).toBeGreaterThan(1);
      await sql(`SELECT sync_version FROM ${SCHEMA}.measurements`);
      const db = await connect();
      try {
        expect((await state(db)).migrations).toContainEqual(
          expect.objectContaining({ migration_name: NAME, finished: true }),
        );
      } finally {
        await db.end();
      }
    }, 90_000);
  }

  it("deploys when the check fails although nothing is pending", async () => {
    const dir = await migrationsDir();
    await proxied(
      (chunk) => (chunk.includes(CHECK) ? "cut" : "pass"),
      async (url) => {
        const run = await migrateDeploy(dir, url);
        expect(run.code, run.stderr).toBe(0);
        expect(run.stdout).not.toContain(SKIPPED);
        expect(run.stdout).toContain("No pending migrations");
      },
    );
  }, 90_000);

  it("gives a check that gets no answer ten seconds in total, then deploys", async () => {
    const dir = await migrationsDir();
    await proxied(
      (chunk) => (chunk.includes(CHECK) ? "stall" : "pass"),
      async (url) => {
        const started = Date.now();
        const run = await migrateDeploy(dir, url);
        expect(run.code, run.stderr).toBe(0);
        expect(run.stdout).toContain("No pending migrations");
        expect(Date.now() - started).toBeGreaterThan(9_000);
        expect(Date.now() - started).toBeLessThan(30_000);
      },
    );
  }, 90_000);

  it("ends its transaction before it disconnects, so a pooler keeps the connection", async () => {
    const dir = await migrationsDir();
    const sent: string[] = [];
    await proxied(
      (chunk) => {
        sent.push(chunk);
        return "pass";
      },
      async (url) => {
        const seen = await migrationState({
          migrationsDir: join(dir, "migrations"),
          connectionString: url,
        });
        expect(seen.settled).toBe(true);
      },
    );
    const wire = sent.join("");
    const goodbye = wire.lastIndexOf("X\0\0\0\x04");
    expect(wire.indexOf(CHECK)).toBeGreaterThan(-1);
    expect(goodbye).toBeGreaterThan(-1);
    expect(wire.indexOf("ROLLBACK")).toBeGreaterThan(wire.indexOf(CHECK));
    expect(wire.indexOf("ROLLBACK")).toBeLessThan(goodbye);
  }, 90_000);

  it("goes on when the lock queries get no answer", async () => {
    const dir = await migrationsDir();
    add0412(dir, { marked: true });
    // Without a limit on the query this never ends and runs into the timeout.
    let stalls = 0;
    await proxied(
      (chunk) => {
        if (!chunk.includes(LOCK)) return "pass";
        stalls++;
        return "stall";
      },
      async (url) => {
        const checked = await precheck(dir, url);
        expect(checked.code, checked.stderr).toBe(0);
        const run = await migrateDeploy(dir, url);
        expect(run.code, run.stderr).toBe(0);
        expect(run.stdout).not.toContain(SKIPPED);
      },
    );
    expect(stalls).toBe(2);
  }, 180_000);

  it("bounds a check whose later query or whose goodbye gets no answer", async () => {
    const dir = await migrationsDir();
    const input = {
      migrationsDir: join(dir, "migrations"),
      limitMs: 1_000,
    };
    // The first one stalls from the first byte on: no answer to the connect.
    for (const needle of ["", "to_regclass", "rolled_back_at IS NULL"]) {
      await proxied(
        (chunk) => (chunk.includes(needle) ? "stall" : "pass"),
        async (url) => {
          const started = Date.now();
          await expect(
            migrationState({ ...input, connectionString: url }),
          ).rejects.toThrow();
          expect(Date.now() - started).toBeLessThan(4_000);
        },
      );
    }
    // The terminate message: the answer is known, only the close is not.
    await proxied(
      (chunk) => (chunk.startsWith("X\0\0\0\x04") ? "stall" : "pass"),
      async (url) => {
        const started = Date.now();
        const seen = await migrationState({ ...input, connectionString: url });
        expect(seen.settled).toBe(true);
        expect(Date.now() - started).toBeLessThan(4_000);
      },
    );
  }, 90_000);

  it("reads through a pooler that refuses statement_timeout at the start", async () => {
    const dir = await migrationsDir();
    await proxied(
      (chunk) => (chunk.includes("statement_timeout\0") ? "refuse" : "pass"),
      async (url) => {
        const refused = new URL(url);
        refused.searchParams.delete("schema");
        const client = new Client({
          connectionString: refused.toString(),
          statement_timeout: 5_000,
        });
        await expect(client.connect()).rejects.toThrow("unsupported startup");
        expect((await migrateDeploy(dir, url)).stdout).toContain(SKIPPED);
      },
    );
  }, 90_000);

  it("stops waiting for the lock once every migration is applied", async () => {
    const dir = await migrationsDir();
    add0412(dir, { marked: true });
    const holder = await connect();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await holder.query("SELECT pg_advisory_lock($1)", [PRISMA_MIGRATE_LOCK]);
      const started = Date.now();
      const waiting = precheckFailedMigration({
        connectionString: probeUrl(),
        migrationsDir: join(dir, "migrations"),
        lockWaitMs: 20_000,
        lockPollMs: 100,
      });
      await vi.waitFor(() =>
        expect(log.mock.calls.flat().join("\n")).toContain("another start"),
      );
      await sql(
        `INSERT INTO ${TABLE} (id, checksum, migration_name, started_at, finished_at, applied_steps_count)
         VALUES ('other-start', 'x', '${NAME}', now(), now(), 1)`,
      );
      expect(await waiting).toBe(0);
      expect(Date.now() - started).toBeLessThan(15_000);
    } finally {
      log.mockRestore();
      await holder.end();
    }
  }, 90_000);
});
