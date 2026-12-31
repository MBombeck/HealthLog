/**
 * The boot notice `docker-entrypoint.sh` prints before `migrate deploy`
 * (`scripts/pending-migrations.mjs`), against the migrated test database.
 *
 * Every shipped migration is applied here, so the count is zero; a
 * migrations directory with one more entry than the database has applied
 * stands for a freshly pulled image, one with an entry less for an older
 * image, and a schema with no migrations table for a first boot.
 */
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  migrationState,
  pendingNotice,
  shippedMigrations,
} from "../../scripts/pending-migrations.mjs";

const MIGRATIONS = join(process.cwd(), "prisma", "migrations");
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true });
});

function connectionString(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set for the integration run");
  return url;
}

describe("pending-migrations boot notice", () => {
  it("counts nothing pending on a database that has applied every migration", async () => {
    const state = await migrationState({
      connectionString: connectionString(),
      migrationsDir: MIGRATIONS,
    });
    expect(shippedMigrations(MIGRATIONS).length).toBeGreaterThan(300);
    expect(state.pending).toEqual([]);
    expect(state.settled).toBe(true);
    expect(pendingNotice(state)).toBe(
      "HealthLog: Database schema is up to date.",
    );
  });

  it("is settled when an applied file reads differently in this image, as Prisma goes on too", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hl-migrations-"));
    tempDirs.push(dir);
    cpSync(MIGRATIONS, dir, { recursive: true });
    const newest = shippedMigrations(MIGRATIONS).at(-1)!;
    appendFileSync(join(dir, newest, "migration.sql"), "\n-- changed\n");
    const state = await migrationState({
      connectionString: connectionString(),
      migrationsDir: dir,
    });
    expect(state.pending).toEqual([]);
    expect(state.settled).toBe(true);
  });

  it("counts a migration the image ships and the database has not applied", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hl-migrations-"));
    tempDirs.push(dir);
    cpSync(MIGRATIONS, dir, { recursive: true });
    mkdirSync(join(dir, "9999_not_applied_yet"));
    writeFileSync(join(dir, "9999_not_applied_yet", "migration.sql"), "");
    // A directory without migration.sql is not a migration.
    mkdirSync(join(dir, "9998_no_sql"));

    const state = await migrationState({
      connectionString: connectionString(),
      migrationsDir: dir,
    });
    expect(state.pending).toEqual(["9999_not_applied_yet"]);
    expect(state.settled).toBe(false);
    const notice = pendingNotice(state);
    expect(notice).toContain("1 database migration pending");
    expect(notice).toContain("pg_dump");
  });

  it("treats a schema without a migrations table as a first boot", async () => {
    const url = new URL(connectionString());
    url.searchParams.set("schema", "schema_never_migrated");
    const state = await migrationState({
      connectionString: url.toString(),
      migrationsDir: MIGRATIONS,
    });
    expect(state.pending).toEqual(shippedMigrations(MIGRATIONS));
    expect(state.settled).toBe(false);
    // A new database gets no dump, so none is announced.
    expect(pendingNotice(state)).toMatch(
      /^HealthLog: New database, applying \d+ migrations\.$/,
    );
  });

  it("warns when a newer image has already migrated the database", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hl-migrations-"));
    tempDirs.push(dir);
    cpSync(MIGRATIONS, dir, { recursive: true });
    const newest = shippedMigrations(MIGRATIONS).at(-1)!;
    rmSync(join(dir, newest), { recursive: true });

    const state = await migrationState({
      connectionString: connectionString(),
      migrationsDir: dir,
    });
    expect(state.pending).toEqual([]);
    expect(state.newer).toEqual([newest]);
    const notice = pendingNotice(state);
    expect(notice).toContain("WARNING");
    expect(notice).toContain(newest);
    expect(notice).not.toContain("up to date");
  });
});
