import { prisma } from "@/lib/db";
import type { SlotWriteClient } from "./auto-take-correction";

import { openRollingSlotForSkip } from "./rolling-anchor";
import {
  loadAttributeMedication,
  resolveForcedSlotForWrite,
  resolveSlotForWriteByBand,
} from "./slot-upsert";

/**
 * The slot a skip, or a row without an outcome, belongs to when the client
 * names an instant: the slot at that instant, else the one whose band holds
 * it. Read against the plan that was live then, as a take is, so skipping
 * yesterday's dose after moving its time answers yesterday's dose.
 */
export async function resolveNamedSlotForWrite(input: {
  userId: string;
  medicationId: string;
  userTz: string;
  instant: Date;
  /** A skip, not a row without an outcome: it may answer an older open dose. */
  skip?: boolean;
  now?: Date;
  client?: SlotWriteClient;
}): Promise<Date | null> {
  const { instant, skip, ...rest } = input;
  const slot =
    (await resolveForcedSlotForWrite({ ...rest, slotInstant: instant })) ??
    (await resolveSlotForWriteByBand({ ...rest, takenAt: instant }))
      .slotInstant;
  if (slot || !skip) return slot;
  const client = input.client ?? prisma;
  const loaded = await loadAttributeMedication({ ...rest, client });
  return (
    loaded && openRollingSlotForSkip(client, { ...rest, ...loaded, instant })
  );
}
