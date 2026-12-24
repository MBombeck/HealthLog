/**
 * What a dose row held before another outcome replaced it.
 *
 * `idempotencyKey` on a row names the write whose outcome the row holds. A
 * take corrected to skipped, a skip somebody took after all, an edit in the
 * history: the key of the old outcome leaves the row then, and with it the
 * only trace that its request was ever answered. A phone that sends it again
 * days later, or a file imported twice, wrote the old outcome back. So every
 * explicit write that replaces an outcome keeps it here, and every writer asks
 * {@link findKeyedIntake} before it writes under a key.
 *
 * The second use is the undo of a take. A skip leaves a recorded take alone,
 * because its sender may not know the take. Putting back the skip that very
 * take replaced is no such case ({@link replacedASkip}).
 */
import type {
  MedicationIntakeEvent,
  Prisma,
  PrismaClient,
} from "@/generated/prisma/client";

type Client = Pick<
  PrismaClient | Prisma.TransactionClient,
  "medicationIntakeEvent" | "medicationIntakeReplacedOutcome"
>;

/**
 * Keep what `before` held, in the transaction that replaces it with an outcome
 * written under `nextKey`. `target` is the row the dose is on now, when a move
 * put it on another one.
 */
export async function keepReplacedOutcome(
  tx: Partial<Pick<Client, "medicationIntakeReplacedOutcome">>,
  before: Pick<
    MedicationIntakeEvent,
    "id" | "userId" | "idempotencyKey" | "skipped" | "syncVersion"
  >,
  nextKey: string | null,
  target: { id: string; syncVersion: number } = {
    id: before.id,
    syncVersion: before.syncVersion + 1,
  },
): Promise<void> {
  const key = before.idempotencyKey === nextKey ? null : before.idempotencyKey;
  if (key === null && !before.skipped) return;
  await tx.medicationIntakeReplacedOutcome?.create({
    data: {
      userId: before.userId,
      intakeEventId: target.id,
      idempotencyKey: key,
      skipped: before.skipped,
      syncVersion: target.syncVersion,
    },
  });
}

/**
 * The row a write under this key put its outcome on, whatever the row holds
 * now, live or undone since. Of any medication: a key names one write, and
 * the caller refuses one that names another medication's.
 */
export async function findKeyedIntake(
  client: Client,
  userId: string,
  idempotencyKey: string,
): Promise<MedicationIntakeEvent | null> {
  const replaced = await client.medicationIntakeReplacedOutcome.findFirst({
    where: { userId, idempotencyKey },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { intakeEvent: true },
  });
  if (replaced) return replaced.intakeEvent;
  return client.medicationIntakeEvent.findUnique({
    where: { userId_idempotencyKey: { userId, idempotencyKey } },
  });
}

/** Of these keys, the ones whose outcome was replaced since. */
export async function replacedKeys(
  client: Pick<Client, "medicationIntakeReplacedOutcome">,
  userId: string,
  keys: readonly string[],
): Promise<Set<string | null>> {
  const rows = await client.medicationIntakeReplacedOutcome.findMany({
    where: { userId, idempotencyKey: { in: [...keys] } },
    select: { idempotencyKey: true },
  });
  return new Set(rows.map((row) => row.idempotencyKey));
}

/** Whether the take on the row replaced a skip and nothing was written since. */
export async function replacedASkip(
  client: Pick<Client, "medicationIntakeReplacedOutcome">,
  row: Pick<MedicationIntakeEvent, "id" | "syncVersion">,
): Promise<boolean> {
  const skip = await client.medicationIntakeReplacedOutcome.findFirst({
    where: {
      intakeEventId: row.id,
      syncVersion: row.syncVersion,
      skipped: true,
    },
    select: { id: true },
  });
  return skip !== null;
}

/** A key already used for a dose of another medication. */
export const KEY_REUSED = {
  message: "The idempotency key already names a dose of another medication",
  status: 422,
  errorCode: "medications.intake.idempotencyKey.reused",
} as const;
