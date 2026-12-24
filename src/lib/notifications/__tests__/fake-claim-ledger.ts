import { vi } from "vitest";

interface LedgerRow {
  recordUserId: string;
  eventType: string;
  dedupKey: string;
  createdAt: Date;
}

/** The part of Prisma `claimNotificationEvent` and its release touch, in memory. */
export function fakeClaimLedger(rows: LedgerRow[] = []) {
  const same = (row: LedgerRow, where: Partial<LedgerRow>) =>
    row.eventType === where.eventType &&
    row.dedupKey === where.dedupKey &&
    (where.recordUserId === undefined ||
      row.recordUserId === where.recordUserId);
  const client = {
    $queryRaw: vi.fn(async () => []),
    notificationEvent: {
      findFirst: vi.fn(
        async ({ where }: { where: Partial<LedgerRow> }) =>
          rows.find((row) => same(row, where)) ?? null,
      ),
      create: vi.fn(async ({ data }: { data: LedgerRow }) => {
        rows.push({ ...data, createdAt: data.createdAt ?? new Date() });
        return data;
      }),
      deleteMany: vi.fn(async ({ where }: { where: Partial<LedgerRow> }) => {
        const keep = rows.filter((row) => !same(row, where));
        const count = rows.length - keep.length;
        rows.splice(0, rows.length, ...keep);
        return { count };
      }),
    },
  };
  return {
    ...client,
    $transaction: vi.fn((run: (tx: typeof client) => Promise<unknown>) =>
      run(client),
    ),
  };
}
