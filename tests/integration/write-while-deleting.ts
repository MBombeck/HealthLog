import { getPrismaClient } from "./setup";

/**
 * Run `work` while a sync writes one more pulse reading, id
 * `written-meanwhile`: a trigger inserts it with the first tombstone, so it
 * lands between two chunks whatever the machine's speed. Its `updated_at`
 * comes from the app's clock, as Prisma's `@updatedAt` writes it.
 */
export async function whileDeleting<T>(
  row: { userId: string; measuredAt: Date },
  work: () => Promise<T>,
): Promise<T> {
  const prisma = getPrismaClient();
  const [db] = await prisma.$queryRaw<[{ now: Date }]>`
    SELECT clock_timestamp()::timestamptz AS now`;
  const aheadMs = Math.round(Date.now() - db.now.getTime()) + 1000;
  await prisma.$executeRawUnsafe(`
    CREATE FUNCTION test_write_meanwhile() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO measurements
        (id, user_id, type, value, unit, source, measured_at, updated_at)
      VALUES
        ('written-meanwhile', TG_ARGV[0], 'PULSE', 80, 'bpm', 'GARMIN',
         TG_ARGV[1]::timestamp, clock_timestamp() + interval '${aheadMs} milliseconds')
      ON CONFLICT DO NOTHING;
      RETURN NULL;
    END $$`);
  try {
    // Both arguments are the test's own: a cuid and an ISO instant.
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER test_write_meanwhile AFTER UPDATE ON measurements
      FOR EACH STATEMENT EXECUTE FUNCTION
      test_write_meanwhile('${row.userId}', '${row.measuredAt.toISOString().replace("Z", "")}')`);
    return await work();
  } finally {
    await prisma.$executeRawUnsafe(
      "DROP FUNCTION test_write_meanwhile() CASCADE",
    );
  }
}
