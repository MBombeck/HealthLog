/**
 * Completing the origin of stored rows a record arriving again names. Both
 * relays use it: the Health Connect write path
 * (`@/lib/import/health-connect/sink`) and the Apple Health batch
 * (`batch-ingest/complete-duplicates.ts`), each with its own rule for what a
 * stored origin may become (`reading-origin.ts`).
 */
import type {
  Prisma,
  PrismaClient,
  RecordingMethod,
} from "@/generated/prisma/client";

/** What a stored origin becomes, or null to leave it (`reading-origin.ts`). */
type CompletionRule = (
  stored: string | null | undefined,
  incoming: string | null | undefined,
) => string | null;

/** The update of one group of rows, as Prisma takes it on either table. */
interface OriginUpdate {
  where: {
    id: { in: string[] };
    OR: Array<{ externalSourceVersion: null | { in: string[] } }>;
  };
  data: { externalSourceVersion: string };
}

/**
 * Stored rows whose origin a record arriving again completes, grouped by the
 * origin they take. `from` holds the stored values being completed, so the
 * write only touches a row still holding one of them (or none).
 */
export class OriginCompletions {
  private readonly byOrigin = new Map<
    string,
    { ids: string[]; from: string[] }
  >();

  constructor(private readonly complete: CompletionRule) {}

  add(
    id: string,
    stored: string | null,
    incoming: string | null | undefined,
  ): void {
    const origin = this.complete(stored, incoming);
    if (origin === null) return;
    const group = this.byOrigin.get(origin) ?? { ids: [], from: [] };
    group.ids.push(id);
    if (stored !== null && !group.from.includes(stored))
      group.from.push(stored);
    this.byOrigin.set(origin, group);
  }

  /** Write every group through `update`, one statement per origin. */
  async write(update: (args: OriginUpdate) => Promise<unknown>): Promise<void> {
    for (const [origin, { ids, from }] of this.byOrigin) {
      await update({
        where: {
          id: { in: ids },
          OR: [
            { externalSourceVersion: null },
            { externalSourceVersion: { in: from } },
          ],
        },
        data: { externalSourceVersion: origin },
      });
    }
  }
}

/**
 * Give stored readings that never said how they came about the method their
 * record now names. A stored method is never replaced.
 */
export async function fillRecordingMethods(
  db: Pick<PrismaClient, "measurement"> | Prisma.TransactionClient,
  rows: ReadonlyArray<{ id: string; method: RecordingMethod }>,
): Promise<void> {
  for (const method of ["ACTIVE", "AUTOMATIC", "MANUAL"] as const) {
    const ids = rows.filter((r) => r.method === method).map((r) => r.id);
    if (ids.length === 0) continue;
    await db.measurement.updateMany({
      where: { id: { in: ids }, recordingMethod: null, deletedAt: null },
      data: { recordingMethod: method },
    });
  }
}
