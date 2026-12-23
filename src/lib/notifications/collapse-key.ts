import { createHash } from "node:crypto";

import type { NotificationPayload } from "@/lib/notifications/types";

/**
 * What a notification is about, in the metadata its producer sends anyway.
 * Two alerts about the same thing share it (a job that failed and then
 * recovered), so the later one replaces the earlier.
 */
const SUBJECT_FIELDS = [
  "medicationId",
  "reminderId",
  "treatmentSeriesId",
  "eventId",
  "metric",
  "source",
  "signal",
  "queue",
  "integration",
  "affectedUserId",
  "applicationUuid",
  "servedPin",
] as const;

/**
 * Apple's documented ceiling for the `apns-collapse-id` header. A longer
 * value is rejected with `BadCollapseId`, i.e. the push is lost.
 */
const MAX_KEY_BYTES = 64;

const digest = (parts: readonly unknown[]): string =>
  createHash("sha256").update(JSON.stringify(parts)).digest("base64url");

/**
 * The key under which a notification REPLACES an earlier one on the device
 * (`apns-collapse-id`, the Web Push `tag`).
 *
 * Keyed on the event type alone, two medications running low on one morning
 * showed as one, and a security alert took a safety alert's place. The key is
 * the producer's own tag where it sets one (a dose slot, `medicationDoseTag`),
 * else the event with the record and the subject. An event that has no
 * subject, like the mood reminder, is one of its kind and keeps its type. In
 * discreet mode the key says nothing.
 */
export function collapseKey(
  payload: Pick<
    NotificationPayload,
    "eventType" | "metadata" | "discreet" | "message"
  > & { recordUserId?: string },
): string {
  if (payload.discreet) return "REMINDER";
  const { eventType, metadata = {} } = payload;
  const own = metadata.webPushTag;
  if (typeof own === "string") {
    return Buffer.byteLength(own, "utf8") <= MAX_KEY_BYTES
      ? own
      : `tag:${digest([own])}`;
  }
  // Two sign-ins are two events: every security alert stands for itself. A
  // system alert without another subject is told apart by where it leads.
  const subject =
    eventType === "SECURITY_ALERT"
      ? [payload.message]
      : [
          ...SUBJECT_FIELDS.map((field) => metadata[field] ?? null),
          eventType === "SYSTEM_ALERT" ? (metadata.url ?? null) : null,
        ];
  if (subject.every((value) => value === null)) return eventType;
  return `${eventType}:${digest([payload.recordUserId ?? null, ...subject]).slice(0, 22)}`;
}
