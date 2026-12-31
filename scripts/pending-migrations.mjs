/**
 * Boot-time notice before `prisma migrate deploy`: how many migrations this
 * image is about to apply, and that a dump is taken first
 * (`scripts/db-dump.mjs`, which imports `pendingMigrations` from here), or
 * that a newer image already migrated this database.
 *
 * Run by `docker-entrypoint.sh` as `node scripts/pending-migrations.mjs`.
 * It only reports. A migration that changes data cannot be undone by pulling
 * the previous image; the dump the entrypoint takes next is the way back.
 *
 * Best effort by design: any failure to count (no `_prisma_migrations` table
 * yet is not a failure, it means every migration is pending) prints one line
 * saying so and exits 0, because a notice is never a reason to keep the app
 * from starting. `migrate deploy` right after it is what decides.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Migration directory names that carry a `migration.sql`, sorted. */
export function shippedMigrations(migrationsDir) {
  return readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => existsSync(join(migrationsDir, name, "migration.sql")))
    .sort();
}

/** Whether a migration folder carries no `migration.sql` (Prisma's P3015). */
function hasIncompleteFolder(migrationsDir) {
  return readdirSync(migrationsDir, { withFileTypes: true }).some(
    (entry) =>
      entry.isDirectory() &&
      !existsSync(join(migrationsDir, entry.name, "migration.sql")),
  );
}

/**
 * A client for the short reads of the boot, and the schema the Prisma URL
 * names. A connection that is lost rejects the query under way and nothing
 * more: without the listener `pg` would end the process. A query that gets
 * no answer gives up after ten seconds. That limit is the client's own,
 * because PgBouncer refuses `statement_timeout` as a startup parameter.
 */
export async function bootClient(connectionString) {
  const { default: pg } = await import("pg");
  const url = new URL(connectionString);
  const schema = url.searchParams.get("schema") || "public";
  url.searchParams.delete("schema");
  const client = new pg.Client({
    connectionString: url.toString(),
    connectionTimeoutMillis: 5_000,
    query_timeout: 10_000,
  });
  client.on("error", () => {});
  return { client, schema };
}

/** How long the whole look at the database may take, connecting included. */
const CHECK_LIMIT_MS = 10_000;

/**
 * How the image and the database stand to each other. `pending`: shipped, not
 * finished applying. `newer`: applied, and later than anything this image
 * ships, so a newer image was here; names below the image's own newest one
 * (a file renamed long ago) do not count. `fresh`: no migration table yet.
 * `settled`: `migrate deploy` has nothing to do or to refuse. Every shipped
 * migration is on record as finished, none is on record as failed, and no
 * folder lacks its file. A file that was edited after it was applied does not
 * count, as it does not for Prisma.
 * Reads `_prisma_migrations` in the schema the connection string names
 * (Prisma's `?schema=` parameter, `public` when absent).
 */
export async function migrationState({
  connectionString,
  migrationsDir,
  limitMs = CHECK_LIMIT_MS,
}) {
  const shipped = shippedMigrations(migrationsDir);
  const { client, schema } = await bootClient(connectionString);
  // Closing the socket fails whatever is waiting on it, the goodbye included.
  const limit = setTimeout(() => client.connection.stream.destroy(), limitMs);
  let connected = false;
  try {
    await client.connect();
    connected = true;
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '5s'");
    const table = await client.query(
      "SELECT to_regclass(format('%I._prisma_migrations', $1::text)) AS t",
      [schema],
    );
    if (!table.rows[0]?.t) {
      return { pending: shipped, newer: [], fresh: true, settled: false };
    }
    const recorded = await client.query(
      `SELECT migration_name, finished_at IS NOT NULL AS finished
         FROM ${table.rows[0].t}
        WHERE rolled_back_at IS NULL`,
    );
    const done = new Set(
      recorded.rows
        .filter((row) => row.finished)
        .map((row) => row.migration_name),
    );
    const newest = shipped.at(-1) ?? "";
    const pending = shipped.filter((name) => !done.has(name));
    return {
      pending,
      newer: [...done].filter((name) => name > newest).sort(),
      fresh: false,
      settled:
        shipped.length > 0 &&
        pending.length === 0 &&
        recorded.rows.every((row) => row.finished) &&
        !hasIncompleteFolder(migrationsDir),
    };
  } finally {
    // Never leave inside the transaction: PgBouncer then closes the server
    // connection, and with it the migration lock another start may hold there.
    if (connected) await client.query("ROLLBACK").catch(() => {});
    await client.end().catch(() => {});
    clearTimeout(limit);
  }
}

/** The shipped migrations the database has not finished applying. */
export async function pendingMigrations(input) {
  return (await migrationState(input)).pending;
}

/** The log line for a state, as the entrypoint prints it. */
export function pendingNotice({ pending, newer, fresh }) {
  if (newer.length > 0) {
    return (
      `HealthLog: WARNING — this database was updated by a newer HealthLog (${newer.at(-1)} is applied, which this image does not ship). ` +
      "Start the newer image again. To go back to this one, restore the dump " +
      "taken before that update (docs/ops/disaster-recovery.md, " +
      '"Going back to before a migration").'
    );
  }
  const count = pending.length;
  if (count === 0) return "HealthLog: Database schema is up to date.";
  if (fresh) return `HealthLog: New database, applying ${count} migrations.`;
  const noun = count === 1 ? "migration" : "migrations";
  return (
    `HealthLog: ${count} database ${noun} pending. ` +
    "Unless DB_BACKUP_BEFORE_MIGRATE=false, a pg_dump of the database is " +
    "written to DB_BACKUP_DIR before they run (docs/ops/disaster-recovery.md); " +
    "a migration is not undone by going back to the previous image."
  );
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) return;
  try {
    const state = await migrationState({
      connectionString,
      migrationsDir: join(process.cwd(), "prisma", "migrations"),
    });
    console.log(pendingNotice(state));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.log(
      `HealthLog: Could not count pending migrations (${reason}); continuing.`,
    );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
