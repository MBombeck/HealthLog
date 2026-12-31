/**
 * `prisma migrate deploy` for the container boot, with one narrow retry: a
 * migration that gave up waiting for a lock.
 *
 * Run by `docker-entrypoint.sh` as `node scripts/migrate-deploy.mjs`.
 *
 * A migration that bounds its lock wait (`lock_timeout`) fails with SQLSTATE
 * 55P03 when something holds the table longer, typically an autovacuum that
 * is preventing wraparound and does not step aside. Prisma then records the
 * attempt as failed, and every later `migrate deploy` stops at P3009 until an
 * operator runs `prisma migrate resolve --rolled-back`: under a restart
 * policy that is a container that never comes up.
 *
 * How `migrate deploy` runs a file decides what a failed one leaves behind,
 * and it depends on the file (Prisma 7, measured against Postgres 18 by
 * `tests/integration/migration-file-transaction.test.ts`):
 *
 * - A file with a dollar-quoted body anywhere (a `DO` block, a function) is
 *   sent as one query, which Postgres runs as one implicit transaction. It
 *   applies whole or not at all, and every lock it takes is held until its
 *   last statement has run.
 * - A file without one is split and sent statement by statement, each
 *   committing on its own. A failure leaves the statements before it applied,
 *   and a top-level `SET LOCAL` has no transaction to be local to.
 *
 * Marking a failed attempt rolled back and running it again is therefore
 * safe for the first kind always, and for the second kind only when every
 * statement is harmless to repeat. A migration declares that it was written
 * for the retry with a `-- @retry-on-lock-timeout` line;
 * `src/__tests__/migration-lock-timeout-guard.test.ts` holds a marked file
 * that is split by statement to the repeatable-statement rule. A file whose
 * one statement builds an index concurrently needs no marker: a failed build
 * leaves only an INVALID index, which the step below drops before the run
 * that builds it again.
 *
 * A deadlock (40P01) is the same failure seen from the other side: the
 * migration holds the locks it took until it commits, and an app transaction
 * that took two of the same tables in the other order makes Postgres cancel
 * one of the two. When the migration is the one cancelled, it rolled back
 * whole, exactly as on a lock timeout.
 *
 * So: on a 55P03 or 40P01 failure of a migration carrying the marker, or of a
 * lone concurrent index build, mark that one migration rolled back and run
 * `migrate deploy` again after a backoff (15, 30, 60, 120, 240 seconds). Any
 * other failure, a lock timeout of any other migration, or a fifth lock
 * timeout in a row, ends the boot with Prisma's exit code exactly as before.
 * The failure is read from Prisma's own report (`Migration name:` and
 * `Database error code:`), or, on a boot after a failed one (P3009), from the
 * `logs` Prisma stored on the failed row in `_prisma_migrations`.
 *
 * Every Prisma call runs with its session pinned to UTC, the way the app's
 * own connections are (`src/lib/db-session.ts`). Almost every `DateTime`
 * column is `timestamp` without a time zone and holds UTC, and Postgres
 * converts between that and `timestamptz` / `now()` through the session time
 * zone. A migration that mixes the two (0372 does) therefore wrote hours-off
 * values on a database whose default zone is not UTC. Prisma ignores `PGTZ`,
 * so the pin rides the connection URL as the libpq `options` parameter, which
 * Prisma passes to the server. `DATABASE_SESSION_OPTIONS_DISABLED` (a pooler
 * that refuses `options`) turns it off, as it does for the app.
 *
 * One more thing is done before every `migrate deploy`: a concurrent index
 * build that failed leaves an INVALID index behind, and the re-run of its
 * migration (`CREATE INDEX CONCURRENTLY IF NOT EXISTS`) would find that index
 * and do nothing, recorded applied with an index the planner never uses. So
 * an INVALID index that a not-yet-applied migration builds concurrently is
 * dropped first, and the run builds it again. An INVALID index whose
 * migration is recorded applied is not touched at boot; it is named on
 * stderr with the rebuild that mends it.
 *
 * Environment:
 *   HEALTHLOG_PRISMA_CLI      Prisma's CLI entry (default: the image's copy)
 *   HEALTHLOG_MIGRATIONS_DIR  where the migration files are (default:
 *                             prisma/migrations under the working directory)
 *   HEALTHLOG_MIGRATE_LOCK_RETRY_DELAYS
 *                             comma-separated backoff in seconds
 * Arguments are passed through to every Prisma call (`--schema …`).
 */
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { migrationState } from "./pending-migrations.mjs";

const DEFAULT_RETRY_DELAYS_S = [15, 30, 60, 120, 240];

/** The line a migration carries when a lock-timeout retry is safe for it. */
export const RETRY_MARKER = /^--\s*@retry-on-lock-timeout\s*$/m;

/** A dollar-quoted body's opening tag: `$$`, `$m$`, `$body$`. */
const DOLLAR_QUOTE = /\$([A-Za-z_][A-Za-z0-9_]*)?\$/;

/**
 * The file's SQL with its line comments removed.
 *
 * @param {string} sql
 * @returns {string}
 */
function withoutComments(sql) {
  return sql.replace(/--[^\n]*/g, "");
}

/**
 * Whether `migrate deploy` sends the file as one query, which Postgres runs
 * as one implicit transaction: it does whenever a dollar-quoted body appears.
 *
 * @param {string} sql
 * @returns {boolean}
 */
export function runsAsOneTransaction(sql) {
  if (typeof sql !== "string") return false;
  return DOLLAR_QUOTE.test(withoutComments(sql));
}

/**
 * The top-level statements of a file, comments removed, bodies blanked.
 *
 * @param {string} sql
 * @returns {string[]}
 */
export function topLevelStatements(sql) {
  if (typeof sql !== "string") return [];
  return withoutComments(sql)
    .replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, "$BODY$")
    .split(";")
    .map((statement) => statement.trim().replace(/\s+/g, " "))
    .filter((statement) => statement.length > 0);
}

/** Lock timeout and deadlock: both leave a marked migration unapplied. */
const LOCK_FAILURES = new Set(["55P03", "40P01"]);
const TIME_ZONE_OPTION = "-c TimeZone=UTC";
const MIGRATION_NAME = /^[A-Za-z0-9_]+$/;

/** The SQLSTATE a P3018 report gives, or null. */
export function errorCodeInReport(text) {
  if (typeof text !== "string") return null;
  return /^Database error code: (\S+)\s*$/m.exec(text)?.[1] ?? null;
}

/**
 * The migration a P3018 report says failed on a lock (a lock timeout or a
 * deadlock), or null. Prisma prints `Migration name: <name>` and
 * `Database error code: <state>` for a migration that failed to apply.
 */
export function lockTimeoutInReport(text) {
  if (typeof text !== "string") return null;
  const name = /^Migration name: (\S+)\s*$/m.exec(text)?.[1];
  const code = errorCodeInReport(text);
  return name && code !== null && LOCK_FAILURES.has(code) ? name : null;
}

/** Exit code of `--precheck` when a failed migration needs the operator. */
export const FAILED_MIGRATION_EXIT = 4;

/**
 * How long `--precheck` waits for another start's migration lock before it
 * stops the boot. A connection that died without the server noticing (a
 * container killed hard) keeps holding the lock until its TCP session is
 * reaped; without a bound the start would wait on it forever.
 */
export const MIGRATE_LOCK_WAIT_MS = 10 * 60 * 1000;

/**
 * Connection-loss signatures in what Prisma stored: the server went away
 * under the migration (restart, stop, network), so it never finished.
 */
const CONNECTION_LOSS =
  /terminating connection|server closed the connection|connection (?:reset|refused|terminated)|Connection to server|ECONNRESET|EPIPE|\b(?:57P01|57P02|57P03|08003|08006|08001)\b|Can't reach database server|kind: Closed/i;

/**
 * The retryable cause stored on a failed row: a lock failure's SQLSTATE, a
 * connection loss, or an interrupted run (a row Prisma never got to write a
 * failure into, which is what a stopped container leaves). Null otherwise.
 *
 * @param {string | null | undefined} logs
 * @returns {string | null}
 */
export function storedFailureCause(logs) {
  if (typeof logs !== "string" || logs.trim() === "") return "interrupted";
  if (lockTimeoutInReport(logs)) return errorCodeInReport(logs);
  const code = errorCodeInReport(logs);
  if (code === null && /canceling statement due to lock timeout/i.test(logs)) {
    return "55P03";
  }
  if (code === null && /deadlock detected/i.test(logs)) return "40P01";
  if (CONNECTION_LOSS.test(logs)) return "connection-lost";
  return null;
}

/** Whether Prisma refused to start because a failed migration is on record. */
function isFailedMigrationOnRecord(output) {
  return /\bP3009\b/.test(output);
}

/**
 * Two files from before the marker rule that are harmless to repeat and run in
 * well under a second: 0595 adds three enum members with `IF NOT EXISTS`, 0610
 * clears one timestamp column. Merged migrations are never edited, so they
 * cannot carry the marker. Closed: a new file carries it.
 */
export const RERUNNABLE_UNMARKED = new Set([
  "0595_screen_time",
  "0610_garmin_intraday_backfill",
]);

/** Whether a migration may be run again after a start that cut it off. */
export function isRerunnable(name, sql) {
  return (
    RERUNNABLE_UNMARKED.has(name) ||
    RETRY_MARKER.test(sql) ||
    isLoneConcurrentBuild(sql)
  );
}

/**
 * Decide whether a failed `migrate deploy` is the one failure retried here.
 *
 * @param {object} input
 * @param {string} input.output    everything Prisma printed
 * @param {Array<{migration_name: string, logs: string | null}> | null} input.failedRows
 *   the unfinished, not-rolled-back rows of `_prisma_migrations`, or null
 *   when they were not read
 * @param {(name: string) => string | null} input.readMigration
 *   the migration's SQL, or null when the image does not ship it
 * @returns {{ retry: true, migration: string, code: string } | { retry: false, reason: string }}
 */
export function decideLockRetry({ output, failedRows, readMigration }) {
  let migration = lockTimeoutInReport(output);
  let code = migration ? errorCodeInReport(output) : null;
  if (!migration && isFailedMigrationOnRecord(output) && failedRows) {
    // More than one failed row is not a state this boot can reason about.
    if (failedRows.length === 1) {
      code = storedFailureCause(failedRows[0].logs);
      migration = code ? failedRows[0].migration_name : null;
    }
  }
  if (!migration) {
    return { retry: false, reason: "not a lock timeout" };
  }
  if (!MIGRATION_NAME.test(migration)) {
    return { retry: false, reason: `unexpected migration name ${migration}` };
  }
  const sql = readMigration(migration);
  if (sql === null) {
    return { retry: false, reason: `${migration} is not in this image` };
  }
  if (!isRerunnable(migration, sql)) {
    return {
      retry: false,
      reason: `${migration} ${causeText(code)} but is not marked safe to re-run`,
    };
  }
  return { retry: true, migration, code };
}

/** `CREATE [UNIQUE] INDEX CONCURRENTLY IF NOT EXISTS "<name>"`, comments aside. */
const CONCURRENT_INDEX =
  /^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\s+IF\s+NOT\s+EXISTS\s+"([^"]+)"/gim;

/** The indexes a migration file builds concurrently. */
export function concurrentIndexesIn(sql) {
  if (typeof sql !== "string") return [];
  const code = sql.replace(/--[^\n]*/g, "");
  return [...code.matchAll(CONCURRENT_INDEX)].map((m) => m[1]);
}

/**
 * What to do about the INVALID indexes in the schema.
 *
 * @param {object} input
 * @param {string[]} input.invalid      names of the INVALID indexes
 * @param {Map<string, string>} input.builtBy
 *   index name → the migration that builds it concurrently
 * @param {Set<string>} input.applied   migrations recorded applied
 * @returns {{ drop: Array<{ index: string, migration: string }>, report: Array<{ index: string, migration: string | null }> }}
 */
export function invalidIndexPlan({ invalid, builtBy, applied }) {
  const drop = [];
  const report = [];
  for (const index of invalid) {
    const migration = builtBy.get(index) ?? null;
    if (migration !== null && !applied.has(migration)) {
      drop.push({ index, migration });
    } else {
      report.push({ index, migration });
    }
  }
  return { drop, report };
}

/**
 * Whether the file is one concurrent index build and nothing else. Such a
 * file runs outside any transaction; a failed build leaves an INVALID index,
 * which `clearInvalidConcurrentIndexes` drops before the next attempt.
 *
 * @param {string} sql
 * @returns {boolean}
 */
export function isLoneConcurrentBuild(sql) {
  const statements = topLevelStatements(sql);
  return (
    statements.length === 1 && concurrentIndexesIn(statements[0]).length === 1
  );
}

/** Every concurrently built index in the migrations directory, by name. */
function concurrentIndexMap(dir) {
  const builtBy = new Map();
  let names = [];
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return builtBy;
  }
  const read = migrationReader(dir);
  for (const name of names) {
    for (const index of concurrentIndexesIn(read(name))) {
      builtBy.set(index, name);
    }
  }
  return builtBy;
}

/**
 * Prisma's migration lock: `migrate deploy` holds this advisory lock (in the
 * schema engine, `pg_advisory_lock(72707369)`) for as long as it migrates.
 */
export const PRISMA_MIGRATE_LOCK = 72707369;

/**
 * Drop the INVALID indexes a migration still to run will build, and name the
 * others. Best effort: a database that cannot be read here is left to
 * `migrate deploy`, which reports its own errors.
 *
 * A concurrent build that is still running looks exactly like a failed one,
 * INVALID with its migration not yet finished. With the web and worker roles
 * in two containers, both run this script, and dropping the index the other
 * one is building cancels its migration and leaves it failed. So the check
 * and the drop run in one transaction that first takes Prisma's migration
 * lock without waiting: when another instance is migrating, nothing here is
 * touched, and while this transaction holds it, no migration starts. An
 * index Postgres reports as being built is never dropped either. One
 * transaction also keeps `lock_timeout` on the statement it bounds behind a
 * transaction pooler.
 */
export async function clearInvalidConcurrentIndexes(
  connectionString,
  migrationsDir,
) {
  if (!connectionString) return;
  const builtBy = concurrentIndexMap(migrationsDir);
  let client;
  try {
    const { default: pg } = await import("pg");
    const url = new URL(connectionString);
    const schema = url.searchParams.get("schema") || "public";
    url.searchParams.delete("schema");
    client = new pg.Client({
      connectionString: url.toString(),
      connectionTimeoutMillis: 5_000,
    });
    await client.connect();
    const schemaSql = client.escapeIdentifier(schema);
    await client.query("BEGIN");
    const locked = await client.query(
      "SELECT pg_try_advisory_xact_lock($1) AS ok",
      [PRISMA_MIGRATE_LOCK],
    );
    if (!locked.rows[0]?.ok) {
      await client.query("ROLLBACK");
      return;
    }
    // Dropping an index takes its table's lock for a moment; never wait on
    // it for long at boot.
    await client.query("SET LOCAL lock_timeout = '5s'");
    const invalid = await client.query(
      `SELECT c.relname AS name FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE NOT i.indisvalid AND n.nspname = $1
          AND NOT EXISTS (
            SELECT 1 FROM pg_stat_progress_create_index p
             WHERE p.index_relid = i.indexrelid
          )`,
      [schema],
    );
    if (invalid.rows.length === 0) {
      await client.query("ROLLBACK");
      return;
    }
    const table = `${schemaSql}._prisma_migrations`;
    const exists = await client.query("SELECT to_regclass($1) AS t", [table]);
    const applied = new Set(
      exists.rows[0]?.t
        ? (
            await client.query(
              `SELECT migration_name FROM ${table}
                WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
            )
          ).rows.map((row) => row.migration_name)
        : [],
    );
    const plan = invalidIndexPlan({
      invalid: invalid.rows.map((row) => row.name),
      builtBy,
      applied,
    });
    for (const { index } of plan.drop) {
      await client.query(
        `DROP INDEX IF EXISTS ${schemaSql}.${client.escapeIdentifier(index)}`,
      );
    }
    await client.query("COMMIT");
    for (const { index, migration } of plan.drop) {
      console.log(
        `HealthLog: dropped the invalid index ${index} a failed concurrent ` +
          `build left behind; ${migration} builds it again.`,
      );
    }
    for (const { index, migration } of plan.report) {
      console.error(
        `HealthLog: WARNING — index ${index} is INVALID` +
          (migration ? ` (built by ${migration}, recorded applied)` : "") +
          `; the planner does not use it. Rebuild it with ` +
          `REINDEX INDEX CONCURRENTLY "${index}".`,
      );
    }
  } catch (error) {
    await client?.query("ROLLBACK").catch(() => {});
    console.error(
      `HealthLog: could not check for invalid indexes before migrating: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  } finally {
    await client?.end().catch(() => {});
  }
}

/** The backoff schedule, from the environment or the default. */
export function retryDelays(raw) {
  if (!raw) return DEFAULT_RETRY_DELAYS_S;
  const delays = raw.split(",").map((part) => Number(part.trim()));
  return delays.every((d) => Number.isFinite(d) && d >= 0)
    ? delays
    : DEFAULT_RETRY_DELAYS_S;
}

/**
 * `DATABASE_URL` with the session time zone pinned to UTC, for Prisma.
 *
 * Appends to an `options` value the operator set rather than replacing it;
 * a later `-c` wins, so an operator's own `TimeZone` gives way to UTC. A URL
 * that does not parse, or a host that disabled the startup options, is
 * returned unchanged.
 *
 * @param {string | undefined} raw
 * @param {{ optionsDisabled?: boolean }} [opts]
 * @returns {string | undefined}
 */
export function utcSessionUrl(raw, { optionsDisabled = false } = {}) {
  if (!raw || optionsDisabled) return raw;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }
  const existing = url.searchParams.get("options")?.trim();
  if (existing && existing.endsWith(TIME_ZONE_OPTION)) return raw;
  url.searchParams.set(
    "options",
    existing ? `${existing} ${TIME_ZONE_OPTION}` : TIME_ZONE_OPTION,
  );
  return url.toString();
}

/** The same switch the app reads in `src/lib/db-session.ts`. */
function sessionOptionsDisabled(env) {
  const raw = env.DATABASE_SESSION_OPTIONS_DISABLED?.trim();
  return raw !== undefined && /^(1|true|yes)$/i.test(raw);
}

/** The environment every Prisma call runs in. */
export function prismaEnv(env = process.env) {
  const url = utcSessionUrl(env.DATABASE_URL, {
    optionsDisabled: sessionOptionsDisabled(env),
  });
  return url === undefined ? { ...env } : { ...env, DATABASE_URL: url };
}

function runPrisma(cli, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      env: prismaEnv(),
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
      process.stdout.write(chunk);
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
      process.stderr.write(chunk);
    });
    child.on("error", (error) => {
      output += String(error);
      resolve({ code: 1, output });
    });
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });
}

/**
 * Whether `migrate deploy` has nothing to do. Then neither it nor the lock it
 * takes is needed. That lock belongs to a database session, and a
 * transaction pooler (PgBouncer) keeps the session open after the container
 * is gone, so a plain restart waited ten minutes for a start that did not
 * exist. Anything but a certain yes runs the deploy.
 */
async function nothingToMigrate(connectionString, migrationsDir) {
  if (!connectionString) return false;
  try {
    return (await migrationState({ connectionString, migrationsDir })).settled;
  } catch {
    return false;
  }
}

/** A client on the database of a Prisma URL, and the schema it names. */
async function openClient(connectionString, options = {}) {
  const { default: pg } = await import("pg");
  const url = new URL(connectionString);
  const schema = url.searchParams.get("schema") || "public";
  url.searchParams.delete("schema");
  const client = new pg.Client({
    connectionString: url.toString(),
    connectionTimeoutMillis: 5_000,
    ...options,
  });
  await client.connect();
  return { client, schema };
}

/** The unfinished, not-rolled-back rows of `_prisma_migrations`. */
async function queryFailedRows(client, schema) {
  const table = `${client.escapeIdentifier(schema)}._prisma_migrations`;
  const { rows } = await client.query(
    `SELECT id, migration_name, logs,
            (SELECT count(*)::int FROM ${table} r
              WHERE r.migration_name = m.migration_name
                AND r.rolled_back_at IS NOT NULL) AS rolled_back_before
       FROM ${table} m
      WHERE finished_at IS NULL AND rolled_back_at IS NULL`,
  );
  return rows;
}

/** The failed rows of `_prisma_migrations`, or null when they cannot be read. */
async function readFailedRows(connectionString) {
  if (!connectionString) return null;
  try {
    const { client, schema } = await openClient(connectionString, {
      statement_timeout: 5_000,
    });
    try {
      return await queryFailedRows(client, schema);
    } finally {
      await client.end().catch(() => {});
    }
  } catch {
    return null;
  }
}

function migrationReader(dir) {
  return (name) => {
    try {
      return readFileSync(join(dir, name, "migration.sql"), "utf8");
    } catch {
      return null;
    }
  };
}

/** One sentence for the boot log: why a migration is being tried again. */
function causeText(code) {
  if (code === "40P01") return "was cancelled in a deadlock (40P01)";
  if (code === "connection-lost") return "lost its database connection";
  if (code === "interrupted") return "was interrupted before it finished";
  return "timed out waiting for a lock (55P03)";
}

/** The first lines of a stored log, for an operator message. */
function excerpt(logs) {
  const lines = String(logs ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 6)
    .join(" | ");
  return lines === ""
    ? "(no log was recorded: the run was interrupted)"
    : lines.slice(0, 600);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The command that clears a failed migration, for the operator message. */
export function resolveCommand(name) {
  return (
    "docker compose run --rm --entrypoint sh app -c " +
    `'NODE_PATH=/opt/prisma-cli/node_modules node /opt/prisma-cli/node_modules/prisma/build/index.js ` +
    `migrate resolve --rolled-back ${name}'`
  );
}

/**
 * Whether marking the failed migration rolled back is a way out: the file
 * applies whole or not at all, is one statement, or was written to be run
 * again. Any other file commits statement by statement, so an attempt that
 * was cut off can have left a part of it in the database, and a second run
 * stops at what is already there.
 *
 * @param {string} name
 * @param {string | null} sql the migration file, null when not in the image
 * @returns {boolean}
 */
export function canBeClearedByHand(name, sql) {
  if (typeof sql !== "string") return false;
  return (
    runsAsOneTransaction(sql) ||
    topLevelStatements(sql).length === 1 ||
    isRerunnable(name, sql)
  );
}

/** What the operator does about failed migrations, as log lines. */
export function recoveryAdvice(names, readMigration) {
  if (
    names.length === 1 &&
    canBeClearedByHand(names[0], readMigration(names[0]))
  ) {
    return [
      "look at the cause above. When it is gone, mark the migration rolled back and start again:",
      `  ${resolveCommand(names[0])}`,
      'docs/ops/deploy.md, "A migration failed".',
    ];
  }
  return [
    "a part of it may already be in the database, and running it again would stop at that part. " +
      "Do not mark it rolled back.",
    "restore the dump from before the update, then start again without interrupting it: " +
      'docs/ops/disaster-recovery.md, "Going back to before a migration".',
    "without a dump, leave the database as it is and ask at https://github.com/MBombeck/HealthLog/issues " +
      "with the lines above.",
  ];
}

/**
 * Before the pre-migration dump: is a failed migration on record, and can the
 * boot clear it by itself? `migrate deploy` refuses everything after a failed
 * row (P3009), so a dump taken first is written for nothing, and under a
 * restart policy it is written on every boot.
 *
 * - none on record: 0, the boot goes on;
 * - one that is marked safe to re-run, whose stored log shows a lock
 *   timeout, a deadlock or a lost connection (or none, an interrupted run),
 *   and that was not marked rolled back before: it is marked rolled back
 *   here, once, and the boot goes on (the deploy that follows applies it);
 * - anything else: the operator message and FAILED_MIGRATION_EXIT.
 *
 * All of it runs in one transaction that first takes Prisma's migration lock
 * without waiting. A migration that another start (the web and worker roles
 * run this script in two containers) is applying right now looks exactly
 * like an interrupted one: started, never finished, no log. Read without the
 * lock, it would be marked rolled back under the running deploy and applied
 * a second time by the deploy that follows. So when the lock is held, this
 * start waits until the other has finished, heals nothing, and leaves what
 * is then on record to its own `migrate deploy`, for at most
 * `MIGRATE_LOCK_WAIT_MS`: a lock still held then ends the boot with
 * FAILED_MIGRATION_EXIT and a message of its own. While the transaction holds
 * the lock, no migration starts, and the row is marked rolled back in it
 * (what `migrate resolve --rolled-back` writes) rather than through a Prisma
 * call that would wait on the same lock.
 *
 * A database that cannot be read is left to `migrate deploy`.
 *
 * @returns {Promise<number>}
 */
export async function precheckFailedMigration({
  connectionString = process.env.DATABASE_URL,
  migrationsDir = process.env.HEALTHLOG_MIGRATIONS_DIR ||
    join(process.cwd(), "prisma", "migrations"),
  lockWaitMs = MIGRATE_LOCK_WAIT_MS,
  lockPollMs = 2_000,
} = {}) {
  if (!connectionString) return 0;
  if (await nothingToMigrate(connectionString, migrationsDir)) return 0;
  let opened;
  try {
    opened = await openClient(connectionString);
  } catch {
    return 0;
  }
  const { client, schema } = opened;

  const readMigration = migrationReader(migrationsDir);
  const stop = (names, why, logs) => {
    console.error(
      `HealthLog: ERROR — migration ${names.join(", ")} failed on an earlier start and is still on record as failed, ` +
        `so no migration can run after it and nothing was changed by this start.\n` +
        `HealthLog: why: ${why}. Recorded: ${excerpt(logs)}\n` +
        recoveryAdvice(names, readMigration)
          .map((line) => `HealthLog: ${line}`)
          .join("\n"),
    );
    return FAILED_MIGRATION_EXIT;
  };

  try {
    await client.query("BEGIN");
    const locked = await client.query(
      "SELECT pg_try_advisory_xact_lock($1) AS ok",
      [PRISMA_MIGRATE_LOCK],
    );
    if (!locked.rows[0]?.ok) {
      await client.query("ROLLBACK");
      const minutes = Math.round(lockWaitMs / 60_000);
      console.log(
        "HealthLog: another start is migrating this database; waiting up to " +
          `${minutes} minutes for it to finish, then migrating without touching its rows.`,
      );
      const deadline = Date.now() + lockWaitMs;
      for (;;) {
        const free = await client.query(
          "SELECT pg_try_advisory_lock($1) AS ok",
          [PRISMA_MIGRATE_LOCK],
        );
        if (free.rows[0]?.ok) {
          await client.query("SELECT pg_advisory_unlock($1)", [
            PRISMA_MIGRATE_LOCK,
          ]);
          return 0;
        }
        if (Date.now() >= deadline) {
          console.error(
            `HealthLog: ERROR — Prisma's migration lock (advisory lock ${PRISMA_MIGRATE_LOCK}) was still held ` +
              `after ${minutes} minutes, so nothing was migrated and nothing was changed by this start.\n` +
              "HealthLog: either another start is still migrating, or a connection that is gone still holds the lock.\n" +
              'HealthLog: docs/ops/deploy.md, "The migration lock is held".',
          );
          return FAILED_MIGRATION_EXIT;
        }
        await sleep(Math.min(lockPollMs, Math.max(0, deadline - Date.now())));
      }
    }
    await client.query("SET LOCAL statement_timeout = '5s'");
    const rows = await queryFailedRows(client, schema);
    if (rows.length === 0) {
      await client.query("ROLLBACK");
      return 0;
    }
    if (rows.length > 1) {
      await client.query("ROLLBACK");
      return stop(
        rows.map((r) => r.migration_name),
        "more than one migration is on record as failed",
        rows[0].logs,
      );
    }
    const [row] = rows;
    const decision = decideLockRetry({
      output: "P3009",
      failedRows: rows,
      readMigration,
    });
    if (!decision.retry) {
      await client.query("ROLLBACK");
      return stop(
        [row.migration_name],
        decision.reason === "not a lock timeout"
          ? "its log shows neither a lock timeout, a deadlock nor a lost connection"
          : decision.reason,
        row.logs,
      );
    }
    if ((row.rolled_back_before ?? 0) > 0) {
      await client.query("ROLLBACK");
      return stop(
        [row.migration_name],
        "it was already marked rolled back by an earlier start and failed again",
        row.logs,
      );
    }
    console.log(
      `HealthLog: migration ${row.migration_name} ${causeText(decision.code)} on an earlier start ` +
        "and is marked safe to re-run; marking it rolled back, once, before migrating.",
    );
    await client.query(
      `UPDATE ${client.escapeIdentifier(schema)}._prisma_migrations
          SET rolled_back_at = now()
        WHERE id = $1 AND finished_at IS NULL AND rolled_back_at IS NULL`,
      [row.id],
    );
    await client.query("COMMIT");
    return 0;
  } catch {
    // No migrations table yet, or a database this start cannot read:
    // `migrate deploy` reports its own errors.
    await client.query("ROLLBACK").catch(() => {});
    return 0;
  } finally {
    await client.end().catch(() => {});
  }
}

async function main({
  cli = process.env.HEALTHLOG_PRISMA_CLI ||
    "/opt/prisma-cli/node_modules/prisma/build/index.js",
  migrationsDir = process.env.HEALTHLOG_MIGRATIONS_DIR ||
    join(process.cwd(), "prisma", "migrations"),
  delays = retryDelays(process.env.HEALTHLOG_MIGRATE_LOCK_RETRY_DELAYS),
  extraArgs = process.argv.slice(2),
} = {}) {
  const readMigration = migrationReader(migrationsDir);
  for (let attempt = 0; ; attempt++) {
    await clearInvalidConcurrentIndexes(
      process.env.DATABASE_URL,
      migrationsDir,
    );
    if (await nothingToMigrate(process.env.DATABASE_URL, migrationsDir)) {
      console.log(
        "HealthLog: skipped prisma migrate deploy: every migration of this image is on record as applied, with the same checksum.",
      );
      return 0;
    }
    const deploy = await runPrisma(cli, ["migrate", "deploy", ...extraArgs]);
    if (deploy.code === 0) return 0;

    const failedRows = isFailedMigrationOnRecord(deploy.output)
      ? await readFailedRows(process.env.DATABASE_URL)
      : null;
    const decision = decideLockRetry({
      output: deploy.output,
      failedRows,
      readMigration,
    });
    if (!decision.retry) {
      if (decision.reason !== "not a lock timeout") {
        console.error(
          `HealthLog: not retrying the migration: ${decision.reason}.`,
        );
      }
      return deploy.code;
    }
    if (attempt >= delays.length) {
      console.error(
        `HealthLog: ERROR — migration ${decision.migration} timed out on a lock ` +
          `${attempt + 1} times in a row; giving up. Something holds the table ` +
          "for minutes: see docs/ops/deploy.md, " +
          '"A migration that timed out on a lock".',
      );
      return deploy.code;
    }
    const delay = delays[attempt];
    const cause = causeText(decision.code);
    console.log(
      `HealthLog: migration ${decision.migration} ${cause} ` +
        `and changed nothing; marking it rolled back and retrying in ` +
        `${delay}s (retry ${attempt + 1} of ${delays.length}).`,
    );
    const resolve = await runPrisma(cli, [
      "migrate",
      "resolve",
      "--rolled-back",
      decision.migration,
      ...extraArgs,
    ]);
    if (resolve.code !== 0) return resolve.code;
    await sleep(delay * 1000);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode =
    process.argv[2] === "--precheck"
      ? await precheckFailedMigration()
      : await main();
}
