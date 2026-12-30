/**
 * What code under the account's row lock needs from a database double: a
 * transaction that runs against the double itself, the lock query, and an
 * account that never deleted its cycle data.
 */
import { vi } from "vitest";

export function withRowLockDouble<T extends object>(double: T) {
  const client = {
    cycleProfile: { findUnique: vi.fn(async () => null) },
    $queryRaw: vi.fn(async () => []),
    ...double,
    $transaction: vi.fn(
      async (fn: (tx: unknown) => unknown): Promise<unknown> => fn(client),
    ),
  };
  return client;
}
