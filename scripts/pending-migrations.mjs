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
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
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

/** The checksum Prisma records for a migration: SHA-256 of its file. */
function migrationChecksum(migrationsDir, name) {
  return createHash("sha256")
    .update(readFileSync(join(migrationsDir, name, "migration.sql")))
    .digest("hex");
}

/**
 * How the image and the database stand to each other. `pending`: shipped, not
 * finished applying. `newer`: applied, and later than anything this image
 * ships, so a newer image was here; names below the image's own newest one
 * (a file renamed long ago) do not count. `fresh`: no migration table yet.
 * `settled`: `migrate deploy` has nothing to do or to refuse. Every shipped
 * file is on record as finished with the checksum it has in this image, and
 * no migration is on record as failed.
 * Reads `_prisma_migrations` in the schema the connection string names
 * (Prisma's `?schema=` parameter, `public` when absent).
 */
export async function migrationState({ connectionString, migrationsDir }) {
  const shipped = shippedMigrations(migrationsDir);
  const { default: pg } = await import("pg");
  const url = new URL(connectionString);
  const schema = url.searchParams.get("schema") || "public";
  url.searchParams.delete("schema");
  const client = new pg.Client({
    connectionString: url.toString(),
    connectionTimeoutMillis: 5_000,
  });
  await client.connect();
  try {
    // Not the `statement_timeout` startup parameter, which PgBouncer refuses.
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
      `SELECT migration_name, checksum, finished_at IS NOT NULL AS finished
         FROM ${table.rows[0].t}
        WHERE rolled_back_at IS NULL`,
    );
    const done = new Map(
      recorded.rows
        .filter((row) => row.finished)
        .map((row) => [row.migration_name, row.checksum]),
    );
    const newest = shipped.at(-1) ?? "";
    return {
      pending: shipped.filter((name) => !done.has(name)),
      newer: [...done.keys()].filter((name) => name > newest).sort(),
      fresh: false,
      settled:
        shipped.length > 0 &&
        recorded.rows.every((row) => row.finished) &&
        shipped.every(
          (name) => done.get(name) === migrationChecksum(migrationsDir, name),
        ),
    };
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end().catch(() => {});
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
