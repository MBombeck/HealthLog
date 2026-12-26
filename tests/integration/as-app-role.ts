/**
 * Run the application under the database role a standard install gives it.
 *
 * Import this module FIRST in a test file: it boots the role
 * (`scripts/db-app-role.mjs`) and points `DATABASE_URL` at it before
 * `@/lib/db` builds its client, so every route the file calls runs with the
 * grants the shipped container has. The suite's own URL is the database
 * owner's, who may do anything, which is how a wipe the role is refused
 * stayed green. `ownerClient` keeps the owner's rights for seeding and
 * truncating.
 *
 * On Postgres before 17 the app stays on the owner by design, and so does
 * the file.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { Client } from "pg";
import { afterAll } from "vitest";

import { PrismaClient } from "@/generated/prisma/client";
import {
  MIN_SERVER_VERSION_NUM,
  appRoleName,
  ensureAppRole,
} from "../../scripts/db-app-role.mjs";

const ownerUrl = process.env.DATABASE_URL!;

const serverVersion = await (async () => {
  const db = new Client({ connectionString: ownerUrl });
  await db.connect();
  try {
    const { rows } = await db.query<{ v: number }>(
      `SELECT current_setting('server_version_num')::int AS v`,
    );
    return rows[0].v;
  } finally {
    await db.end();
  }
})();

const roleUrl = await ensureAppRole({
  ...process.env,
  DATABASE_URL: ownerUrl,
  DB_APP_ROLE: undefined,
} as NodeJS.ProcessEnv);
if (!roleUrl && serverVersion >= MIN_SERVER_VERSION_NUM) {
  throw new Error("the app role was not set up; this file would prove nothing");
}
if (roleUrl) process.env.DATABASE_URL = roleUrl;

/** The owner's client: seeding, truncating, looking at what is left. */
export const ownerClient = new PrismaClient({
  adapter: new PrismaPg({ connectionString: ownerUrl }),
});

afterAll(async () => {
  const { prisma } = await import("@/lib/db");
  await prisma.$disconnect();
  await ownerClient.$disconnect();
  process.env.DATABASE_URL = ownerUrl;
  // The role is cluster-wide: hand back its grants and drop it, so no other
  // file sees it.
  const db = new Client({ connectionString: ownerUrl });
  await db.connect();
  try {
    if (roleUrl) {
      const role = `"${appRoleName(new URL(ownerUrl).pathname.slice(1))}"`;
      await db.query(`DROP OWNED BY ${role}`);
      await db.query(`DROP ROLE ${role}`);
    }
    await db.query(`DROP SCHEMA IF EXISTS pgboss CASCADE`);
  } finally {
    await db.end();
  }
});
