/**
 * The relay outbox as rows (`push_relay_deliveries`): writing pushes into it,
 * taking them for one run, and what a waiting push needs known about it (the
 * keys it was sealed for, the ledger entry of its send). What the
 * relay's answers do to a row is `relay-send.ts`.
 *
 * One run sends a row at a time. A row being sent has its next attempt a
 * lease ahead ({@link LEASE_MS}): the request that wrote it holds it from the
 * start, every other run takes only rows that are due and moves them ahead in
 * the same statement ({@link claimRows}). A run that dies leaves its rows to
 * the minute pass once the lease ran out.
 */
import { randomUUID } from "node:crypto";

import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { settleWaitingAttempt } from "@/lib/notifications/senders/push-attempt-record";
import type { SealedFor } from "@/lib/push-relay/envelope";
import { publishedSenderKeys } from "@/lib/push-relay/sender-keys";

export type RelayPushClass = "alert" | "silent" | "liveactivity";

export interface RelayActivity {
  /** `start` or `update`; absent for an end (the relay's default). */
  event?: "start" | "update";
  /** The closed content state (`live-activity.ts`); start and update only. */
  state?: Readonly<Record<string, string | number | boolean>>;
  token: string;
  bindingKey: string;
  statement: Record<string, unknown>;
  signature: string;
}

export interface RelayItemInput {
  deviceId: string;
  ref: string;
  pushClass: RelayPushClass;
  eventType: string;
  envelope?: string;
  collapse?: string;
  activity?: RelayActivity;
  expiresAt: Date;
  /**
   * `DATA_CHANGED` only: the domains the wake announces, kept beside the
   * envelope (never on the wire), so a wake the relay refuses or drops puts
   * them back for the next one.
   */
  domains?: readonly string[];
  /**
   * A Live Activity start only: the dose it is for, kept on its outbox row
   * so the dose starts once (`doseStartHeld`, `live-activity-settle.ts`).
   */
  dose?: { medicationId: string; slotInstant: Date };
  /**
   * A silent push sent over the relay although the device's own pushes take
   * this server's key (the binding activation, `SealedTarget.via`): never
   * owed when the relay refuses or drops it. A debt is paid over the
   * device's own way, which cannot activate anything; the Live Activity
   * pass sends the activation again instead.
   */
  neverOwed?: boolean;
  /** The keys the envelope was sealed for (`SealedPush.sealedFor`). */
  sealedFor?: SealedFor;
  /** An alert only: where its send is recorded ({@link LedgerEntry}). */
  ledger?: LedgerEntry;
}

/**
 * The `push_attempts` row of an alert's send, named before it is written, so
 * a push that had to wait can turn it into how it ended.
 */
export interface LedgerEntry {
  id: string;
  /** Not always the push's `eventType` (the template it travels as). */
  event: string;
}

export function ledgerEntry(event: string): LedgerEntry {
  return { id: randomUUID(), event };
}

/**
 * How long a run holds the rows it is sending: longer than one request can
 * take with its repeats (a corrected clock, the other keys of a rotation).
 */
const LEASE_MS = 60_000;

/**
 * Write the items, held for the caller until `leasedUntil`: `own` are the
 * rows this call made. `earlier` are items whose ref was queued before and
 * still waits (the fixed one of an Activity's end): not the caller's to send
 * unless they are due.
 */
export async function queueItems(items: RelayItemInput[]): Promise<{
  own: string[];
  leasedUntil: Date;
  earlier: Array<{ id: string; ref: string }>;
}> {
  const leasedUntil = new Date(Date.now() + LEASE_MS);
  const rows = await prisma.pushRelayDelivery.createManyAndReturn({
    data: items.map((item) => ({
      deviceId: item.deviceId,
      ref: item.ref,
      pushClass: item.pushClass,
      eventType: item.eventType,
      item: {
        ...(item.envelope ? { envelope: item.envelope } : {}),
        ...(item.collapse ? { collapse: item.collapse } : {}),
        ...(item.activity
          ? {
              activity: {
                ...item.activity,
                statement: item.activity.statement as Prisma.InputJsonObject,
                ...(item.activity.state
                  ? { state: { ...item.activity.state } }
                  : {}),
              },
            }
          : {}),
        ...(item.domains ? { domains: [...item.domains] } : {}),
        ...(item.neverOwed ? { neverOwed: true } : {}),
        ...(item.sealedFor ? { sealedFor: item.sealedFor } : {}),
        ...(item.ledger ? { ledger: { ...item.ledger } } : {}),
      },
      expiresAt: item.expiresAt,
      nextAttemptAt: leasedUntil,
      ...(item.dose
        ? {
            medicationId: item.dose.medicationId,
            slotInstant: item.dose.slotInstant,
          }
        : {}),
    })),
    skipDuplicates: true,
    select: { id: true },
  });
  const own = rows.map((r) => r.id);
  const earlier =
    own.length === items.length
      ? []
      : await prisma.pushRelayDelivery.findMany({
          where: {
            status: "pending",
            id: { notIn: own },
            OR: items.map((i) => ({ deviceId: i.deviceId, ref: i.ref })),
          },
          select: { id: true, ref: true },
        });
  return { own, leasedUntil, earlier };
}

/**
 * Take these rows for this run and return the ones it got. `leasedUntil` is
 * the lease this run already holds them under (it wrote them); without it
 * only rows that are due are taken. One statement, so of two runs after the
 * same row one gets it.
 */
export async function claimRows(
  ids: string[],
  leasedUntil?: Date,
): Promise<string[]> {
  const now = new Date();
  const rows = await prisma.pushRelayDelivery.updateManyAndReturn({
    where: {
      id: { in: ids },
      status: "pending",
      nextAttemptAt: leasedUntil ?? { lte: now },
    },
    data: { nextAttemptAt: new Date(now.getTime() + LEASE_MS) },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

export type PendingRow = Awaited<ReturnType<typeof loadPending>>[number];

export function loadPending(ids: string[]) {
  return prisma.pushRelayDelivery.findMany({
    where: { id: { in: ids }, status: "pending" },
    select: {
      id: true,
      ref: true,
      pushClass: true,
      eventType: true,
      item: true,
      expiresAt: true,
      attempts: true,
      reason: true,
      device: {
        select: {
          id: true,
          userId: true,
          apnsToken: true,
          apnsEnvironment: true,
          pushKeyPublic: true,
          relayState: true,
        },
      },
    },
  });
}

/** The sender keys the apps trust; read only when an envelope waits. */
export async function trustedSenders(rows: PendingRow[]): Promise<string[]> {
  if (rows.every((r) => sealedForOf(r) === undefined)) return [];
  const keys = await prisma.pushEnvelopeKeys.findUnique({
    where: { id: "singleton" },
    select: {
      senderPublicKey: true,
      previousSenderPublicKey: true,
      previousRetiredAt: true,
    },
  });
  return publishedSenderKeys(keys).map((k) => k.publicKey);
}

export function sealedForOf(row: PendingRow): unknown {
  return (row.item as { sealedFor?: unknown } | null)?.sealedFor;
}

/**
 * The end of an alert that had waited, for the attempt ledger. Its send had
 * recorded that it waits; that entry becomes the end, else the operator's
 * delivery card counts it as skipped for good, and a job that sends once a
 * day and looks for an `ok` sends it again. A push final in its first attempt
 * was recorded by the send itself.
 */
export function recordLateOutcome(
  row: PendingRow,
  status: "accepted" | "dropped" | "failed",
  reason: string | null,
) {
  const ledger = (row.item as { ledger?: LedgerEntry } | null)?.ledger;
  if (!ledger) return;
  if (row.attempts === 0 && row.reason === null) return;
  settleWaitingAttempt(ledger.id, {
    userId: row.device.userId,
    channel: "APNS",
    eventType: ledger.event,
    ...(status === "accepted"
      ? { result: "ok" }
      : {
          result: "error",
          reason: `relay_item_failed:${reason ?? "failed"}`,
        }),
  });
}
