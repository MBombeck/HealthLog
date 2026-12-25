import { refundRateLimit } from "@/lib/rate-limit";

/** The per-user bucket a supplement label read is charged to. */
export function supplementLabelBucket(userId: string): string {
  return `supplement-label:${userId}`;
}

/** Hand back the slot of a read that never reached the provider. Best effort. */
export async function refundSupplementLabelSlot(userId: string): Promise<void> {
  try {
    await refundRateLimit(supplementLabelBucket(userId));
  } catch {
    // The original response matters more than the bookkeeping.
  }
}
