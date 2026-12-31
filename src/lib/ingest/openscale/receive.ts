/**
 * One message from openScale-sync, taken in for one openScale user: which of
 * its weigh-ins count, what is written and taken back, and what follows a
 * written reading (records, check-ups, arrivals, rollups, caches).
 */
import { emitInsertedMeasurementArrivals } from "@/lib/arrivals/measurement-emit";
import { fireAndForget } from "@/lib/logging/fire-and-forget";
import { enqueueRecordJobs } from "@/lib/measurements/batch-ingest/report";
import { ownRecord } from "@/lib/own-key";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import {
  openscaleWeighInSchema,
  type OpenscaleWebhookAnswer,
  type OpenscaleWebhookMessage,
  type OpenscaleWeighIn,
} from "@/lib/validations/openscale-webhook";

import { readWeighIn } from "./weigh-in";
import {
  removeWeighIns,
  writeWeighIns,
  type OpenscaleBridge,
  type TouchedReading,
  type WrittenWeighIns,
} from "./write";

/** More weigh-ins than this refold their days in the queue. */
const INLINE_REFOLD_WEIGH_INS = 30;

/** A weigh-in older than this is deleted in HealthLog, not from openScale. */
const FOLLOW_DELETION_MS = 24 * 60 * 60 * 1000;

export interface OpenscaleMessage {
  event: OpenscaleWebhookMessage["event"];
  /** The weigh-ins that could be read, of every openScale user. */
  weighIns: OpenscaleWeighIn[];
  unreadable: number;
  /** Every openScale user the message names, with the name it gives. */
  users: Map<number, string | undefined>;
  deletion?: Date;
}

/** The weigh-ins of a message, each read on its own. */
export function openMessage(
  message: OpenscaleWebhookMessage,
): OpenscaleMessage {
  const users = new Map<number, string | undefined>();
  const weighIns: OpenscaleWeighIn[] = [];
  let unreadable = 0;
  if (message.event === "delete" || message.event === "clear") {
    users.set(message.userId, undefined);
  } else if (message.event !== "test") {
    for (const item of message.measurements ?? [message]) {
      const parsed = openscaleWeighInSchema.safeParse(item);
      if (!parsed.success) {
        unreadable += 1;
        continue;
      }
      weighIns.push(parsed.data);
      users.set(parsed.data.userId, parsed.data.username);
    }
  }
  return {
    event: message.event,
    weighIns,
    unreadable,
    users,
    ...(message.event === "delete" ? { deletion: new Date(message.date) } : {}),
  };
}

/** `failed` counts values the phone has to send again. */
export async function receiveMessage(
  bridge: OpenscaleBridge,
  message: OpenscaleMessage,
  { tz, now = new Date() }: { tz: string; now?: Date },
): Promise<{ answer: OpenscaleWebhookAnswer; failed: number }> {
  const { userId } = bridge;
  const mine = message.weighIns.filter(
    (weighIn) => weighIn.userId === bridge.openscaleUser,
  );
  const forMe = message.users.has(bridge.openscaleUser);
  const read = mine.map((weighIn) => readWeighIn(weighIn, { tz, now }));
  const written = await writeWeighIns(bridge, read);

  // `clear` empties a user in openScale; HealthLog keeps what it has. A clear
  // the phone could not post comes back as one deletion per weigh-in, so a
  // deletion is followed only while the weigh-in is fresh.
  const deletion = forMe ? message.deletion : undefined;
  const fresh =
    deletion !== undefined &&
    now.getTime() - deletion.getTime() < FOLLOW_DELETION_MS;
  // An update lists every value the weigh-in has, so one that is missing was
  // removed in openScale.
  const removals = fresh
    ? [{ measuredAt: deletion }]
    : message.event === "update"
      ? read.flatMap((r, i) =>
          mine[i]!.values?.length && r.named.size > 0
            ? [{ measuredAt: r.measuredAt, except: r.named }]
            : [],
        )
      : [];
  const removed: TouchedReading[] = [];
  try {
    await removeWeighIns(bridge, removals, removed);
  } finally {
    // Also when the removal ran into a lock: what is stored by then reads
    // `unchanged` when the phone sends it again, so this is its only chance.
    await afterWrite(userId, mine.length, written, removed);
  }

  const skippedByReason = ownRecord<number>();
  const skip = (reason: string, count: number) => {
    skippedByReason[reason] = (skippedByReason[reason] ?? 0) + count;
  };
  if (message.unreadable > 0) skip("unreadable", message.unreadable);
  for (const skipped of [written.skipped, ...read.map((r) => r.skipped)]) {
    for (const [reason, count] of Object.entries(skipped)) skip(reason, count);
  }
  const single = message.event === "delete" || message.event === "clear";
  return {
    failed: written.failed,
    answer: {
      event: message.event,
      weighIns: mine.length,
      otherUsers: single
        ? Number(!forMe)
        : message.weighIns.length - mine.length,
      inserted: written.inserted,
      updated: written.updated,
      unchanged: written.unchanged,
      duplicates: written.duplicates,
      kept: written.kept + Number(deletion !== undefined && !fresh),
      deleted: removed.length,
      skipped: Object.values(skippedByReason).reduce((a, b) => a + b, 0),
      skippedByReason,
    },
  };
}

/** Everything that follows a changed reading: records, arrivals, the tail. */
async function afterWrite(
  userId: string,
  weighIns: number,
  written: WrittenWeighIns,
  removed: readonly TouchedReading[],
): Promise<void> {
  await enqueueRecordJobs({
    userId,
    processed: weighIns,
    tallies: {
      insertedCount: written.inserted,
      updatedCount: written.updated,
    },
  });
  if (written.insertedRows.length > 0) {
    fireAndForget(
      () =>
        emitInsertedMeasurementArrivals(
          userId,
          written.insertedRows,
          "openscale",
        ),
      { action: "arrival.emit" },
    );
  }
  await afterMeasurementMutation(userId, [...written.touched, ...removed], {
    source: "sync",
    label: "ingest.openscale",
    refold: weighIns > INLINE_REFOLD_WEIGH_INS ? "queued" : "inline",
  });
}
