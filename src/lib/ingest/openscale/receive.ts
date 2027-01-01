/**
 * One message from openScale-sync, taken in for one openScale user: which of
 * its weigh-ins count, what is written and taken back, and what follows a
 * written reading (records, check-ups, arrivals, rollups, caches).
 */
import { emitInsertedMeasurementArrivals } from "@/lib/arrivals/measurement-emit";
import { withJobLock, type GuardedRun } from "@/lib/jobs/job-lock";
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

/** More weigh-ins than this are a full sync: one at a time, refolded in the queue. */
const FULL_SYNC_WEIGH_INS = 30;

/** How long a full sync waits for the one before it; the app waits 30 s. */
const TURN_WAIT_MS = 10_000;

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

/**
 * `failed` counts values the phone has to send again; `outcomes` is for the
 * audit log and never goes into the answer.
 */
type Received = {
  answer: OpenscaleWebhookAnswer;
  outcomes: Record<
    "inserted" | "updated" | "unchanged" | "duplicates" | "kept" | "deleted",
    number
  > & { skippedByReason: Record<string, number> };
  failed: number;
};

/**
 * The app gives up on a full sync after 30 s and sends it all again, while the
 * first one is still being stored. The second waits its turn, then finds
 * nearly everything stored; `ran: false` when the first takes longer still.
 */
export async function receiveInTurn(
  bridge: OpenscaleBridge,
  message: OpenscaleMessage,
  options: { tz: string },
): Promise<GuardedRun<Received>> {
  const receive = () => receiveMessage(bridge, message, options);
  if (message.weighIns.length <= FULL_SYNC_WEIGH_INS) {
    return { ran: true, result: await receive() };
  }
  return withJobLock(`openscale-sync:${bridge.tokenId}`, receive, undefined, {
    waitMs: TURN_WAIT_MS,
    pollMs: 250,
  });
}

async function receiveMessage(
  bridge: OpenscaleBridge,
  message: OpenscaleMessage,
  { tz, now = new Date() }: { tz: string; now?: Date },
): Promise<Received> {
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
  const leaveOut = (reason: string, count: number) => {
    skippedByReason[reason] = (skippedByReason[reason] ?? 0) + count;
  };
  if (message.unreadable > 0) leaveOut("unreadable", message.unreadable);
  for (const skipped of [written.skipped, ...read.map((r) => r.skipped)]) {
    for (const [reason, count] of Object.entries(skipped))
      leaveOut(reason, count);
  }
  const single = message.event === "delete" || message.event === "clear";
  // A value the record holds is found before its metric's exclusion is asked,
  // so the two have to read the same in the answer.
  const { sync_excluded: excluded = 0, ...unstorable } = skippedByReason;
  return {
    failed: written.failed,
    outcomes: {
      inserted: written.inserted,
      updated: written.updated,
      unchanged: written.unchanged,
      duplicates: written.duplicates,
      kept: written.kept + Number(deletion !== undefined && !fresh),
      deleted: removed.length,
      skippedByReason,
    },
    answer: {
      event: message.event,
      weighIns: mine.length,
      otherUsers: single
        ? Number(!forMe)
        : message.weighIns.length - mine.length,
      received:
        written.inserted +
        written.updated +
        written.unchanged +
        written.duplicates +
        written.kept +
        excluded,
      skipped: Object.values(unstorable).reduce((a, b) => a + b, 0),
      skippedByReason: unstorable,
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
    refold: weighIns > FULL_SYNC_WEIGH_INS ? "queued" : "inline",
  });
}
