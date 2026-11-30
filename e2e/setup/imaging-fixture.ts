/**
 * The imaging spec's account hygiene: it owns the exams it counts, and puts
 * the `imaging` module back to its default-on state before each test.
 */
import pg from "pg";

import { E2E_USER } from "./global-setup";

async function withUser<T>(fn: (pool: pg.Pool, userId: string) => Promise<T>) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("[imaging-fixture] DATABASE_URL is not set");
  const pool = new pg.Pool({ connectionString: url });
  try {
    const res = await pool.query<{ id: string }>(
      "SELECT id FROM users WHERE username = $1",
      [E2E_USER.username],
    );
    const id = res.rows[0]?.id;
    if (!id) throw new Error("[imaging-fixture] e2e user not seeded");
    return await fn(pool, id);
  } finally {
    await pool.end();
  }
}

/** The files the spec uploads from the exam sheet, by their names. */
export const IMAGING_SPEC_UPLOADS = ["chip-guard", "discard", "follow"];

/**
 * Remove the e2e user's imaging exams (their links cascade) and the files the
 * spec uploaded, so no run leaves documents in a vault other specs read.
 */
export async function resetImaging(): Promise<void> {
  await withUser(async (pool, userId) => {
    await pool.query("DELETE FROM imaging_exams WHERE user_id = $1", [userId]);
    await pool.query(
      "DELETE FROM inbound_documents WHERE user_id = $1 AND filename = ANY($2)",
      [userId, IMAGING_SPEC_UPLOADS.map((name) => `${name}.pdf`)],
    );
  });
}

/** Default-on is absence: clear the `imaging` key from the preferences. */
export async function ensureImagingModuleOn(): Promise<void> {
  await withUser((pool, userId) =>
    pool.query(
      "UPDATE users SET module_preferences_json = module_preferences_json - 'imaging' WHERE id = $1 AND module_preferences_json ? 'imaging'",
      [userId],
    ),
  );
}
