/**
 * What a restore holds while it writes a document vault, measured.
 *
 * A copy with a hundred documents of 9.9 MB killed the server in the middle
 * of the restore, in a container of 1536 MB. The pass over the readings skips
 * every other section of the file, and the scanner gathered a skipped section
 * whole before it dropped it (`backup-json-scan.ts`).
 *
 * How it measures. Every reading follows a forced collection, so it counts
 * what is HELD: the heap plus the buffers outside it, which is where document
 * bytes live. A reading is asked for on a timer, so they fall inside every
 * pass over the file, and at each step of the restore. A forced collection
 * stops the process, for 0.6 s on a single slow core, so the next is taken
 * only after a pause of three times what the last one cost, whoever asks: a
 * quarter of the time at most goes to collecting. The one at the end always is
 * taken. The pause must stay short beside a pass over the file, or a pass that
 * gathers the documents fits between two readings.
 */
import { randomBytes } from "node:crypto";
import v8 from "node:v8";
import vm from "node:vm";

import { afterAll, describe, expect, it } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";

const OWNER = "restore-document-memory-owner";
const DOCUMENT_BYTES = 4 * 1024 * 1024;
/**
 * Forty documents are 213 MB of JSON, so a pass that gathers them is far past
 * this. What stays below it is Prisma's debug history: its last hundred
 * statements with their parameters, about a dozen documents, however many
 * there are.
 */
const GROWTH_BUDGET_BYTES = 100 * 1024 * 1024;

const forceGc = ((): (() => void) => {
  v8.setFlagsFromString("--expose-gc");
  const gc = vm.runInNewContext("gc") as () => void;
  v8.setFlagsFromString("--no-expose-gc");
  return gc;
})();

function heldBytes(): number {
  forceGc();
  forceGc();
  const { heapUsed, external } = process.memoryUsage();
  return heapUsed + external;
}

/** The shortest pause between two readings, from the end of the last one. */
const READING_PAUSE_MS = 50;

const mb = (bytes: number): string => (bytes / 1024 / 1024).toFixed(1);

async function growthForVaultOf(
  documents: number,
): Promise<{ growth: number; samples: number }> {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  await prisma.user.create({
    data: { id: OWNER, username: OWNER, role: "ADMIN" },
  });
  for (let i = 0; i < documents; i++) {
    // Written by the database's own function from a short seed, so the fixture
    // leaves nothing large behind in this process.
    await prisma.$executeRawUnsafe(
      `INSERT INTO inbound_documents
         (id, user_id, mime_type, byte_size, content_encrypted, updated_at)
       SELECT $1, $2, 'application/pdf', $3::int,
              string_agg(sha256(($4 || g)::bytea), ''::bytea), now()
       FROM generate_series(1, $3::int / 32) AS g`,
      `memdoc${i}`,
      OWNER,
      DOCUMENT_BYTES,
      randomBytes(8).toString("hex"),
    );
  }
  const { storeBackupBlob } = await import("@/lib/export/store-backup-blob");
  const { streamFullBackupJson } =
    await import("@/lib/export/full-backup-stream");
  const { restoreBackup } = await import("@/lib/export/restore-backup");
  const { STORED_BACKUP_SELECT } = await import("@/lib/export/stored-backup");
  const { id } = await storeBackupBlob(
    prisma,
    { userId: OWNER, type: "WEEKLY_AUTO" },
    (write) =>
      streamFullBackupJson(prisma, OWNER, write, {
        purpose: "disaster-recovery",
      }),
  );
  const backup = await prisma.dataBackup.findUniqueOrThrow({
    where: { id },
    select: STORED_BACKUP_SELECT,
  });

  const before = heldBytes();
  let peak = before;
  let samples = 0;
  let collectingMs = 0;
  const startedAt = performance.now();
  let nextReadAt = startedAt + READING_PAUSE_MS;
  const read = () => {
    const from = performance.now();
    samples++;
    peak = Math.max(peak, heldBytes());
    const until = performance.now();
    const cost = until - from;
    collectingMs += cost;
    nextReadAt = until + Math.max(READING_PAUSE_MS, 3 * cost);
  };
  const sample = () => {
    if (performance.now() >= nextReadAt) read();
  };
  const timer = setInterval(sample, READING_PAUSE_MS);
  const outcome = await restoreBackup({
    backup,
    actorUserId: OWNER,
    ipAddress: null,
    restoreInstanceSettings: false,
    progress: sample,
  }).finally(() => clearInterval(timer));
  read();
  const restoreMs = performance.now() - startedAt;
  expect(outcome.ok).toBe(true);
  expect(await prisma.inboundDocument.count({ where: { userId: OWNER } })).toBe(
    documents,
  );
  process.stderr.write(
    `[restore-document-memory] ${documents} documents: held grew by ` +
      `${mb(peak - before)} MB (${samples} samples), ` +
      `${(restoreMs / 1000).toFixed(1)} s, ` +
      `${(collectingMs / 1000).toFixed(1)} s of it collecting\n`,
  );
  return { growth: peak - before, samples };
}

afterAll(async () => {
  await truncateAllTables(getPrismaClient());
});

describe("restore of a document vault under a memory budget", () => {
  it("does not hold the documents it reads past", async () => {
    // The first restore loads modules and compiles queries, so it warms up.
    await growthForVaultOf(2);
    const { growth, samples } = await growthForVaultOf(40);
    expect(samples).toBeGreaterThan(5);
    expect(growth).toBeLessThan(GROWTH_BUDGET_BYTES);
    // A quiet machine needs 40 s, half a slow core about 200 s (reckoned from
    // a restore of 119 s beside its collections): three times that.
  }, 600_000);
});
