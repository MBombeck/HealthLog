/**
 * Two writers of one dose, in a chosen order: the slot's lock is held while
 * the requests start one after the other and queue behind it, so the second
 * decides on what the first left, never on what it read before.
 */
import { lockSlot, slotLockKey } from "@/lib/medications/scheduling/slot-lock";
import { getPrismaClient } from "./setup";

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

export async function behindSlotLock<T>(
  ref: { userId: string; medicationId: string; slot: Date },
  requests: ReadonlyArray<() => Promise<T>>,
): Promise<T[]> {
  const started: Promise<T>[] = [];
  await getPrismaClient().$transaction(
    async (tx) => {
      await lockSlot(tx, slotLockKey(ref));
      for (const request of requests) {
        started.push(request());
        await pause(700);
      }
    },
    { timeout: 30_000 },
  );
  return Promise.all(started);
}
