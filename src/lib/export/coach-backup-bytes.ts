/**
 * The Coach backup's stored bytes on the way back in, from either end of the
 * contract: a disaster-recovery file's ciphertext decoded as it is, a portable
 * file's text sealed under this instance's key. Split out of
 * `coach-backup.ts`, which restores with them.
 */
import { Buffer } from "node:buffer";

import { encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import type {
  RestoredCoachConversation,
  RestoredCoachMessage,
} from "./coach-backup";

/**
 * A turn's stored bytes, whichever end of the contract the file came from.
 *
 * A disaster-recovery file carries ciphertext that decodes straight back into
 * the column. A portable file carries plaintext, which has to be encrypted on
 * the way in — the target instance's key, not the source's, which is the whole
 * point of a portable file being portable.
 */
export function resolveTurnBytes(
  message: RestoredCoachMessage,
): Uint8Array<ArrayBuffer> {
  if (message.contentEncrypted !== undefined) {
    return decodeBase64(message.contentEncrypted);
  }
  return encryptToBytes(message.content ?? "");
}

/**
 * A turn's stored tables, from either end of the contract. A
 * disaster-recovery file carries the ciphertext; a portable file carries the
 * JSON, sealed here under the target instance's key. Neither end writes a
 * zero-byte ciphertext for a turn without tables.
 */
export function resolveResultsBytes(
  message: RestoredCoachMessage,
): Uint8Array<ArrayBuffer> | null {
  if (message.resultsEncrypted !== undefined) {
    return message.resultsEncrypted === null
      ? null
      : decodeBase64(message.resultsEncrypted);
  }
  return message.resultsJson ? encryptToBytes(message.resultsJson) : null;
}

/** A turn's stored trail, from either end of the contract. */
export function resolveTrailBytes(
  message: RestoredCoachMessage,
): Uint8Array<ArrayBuffer> | null {
  if (message.trailEncrypted !== undefined) {
    return message.trailEncrypted === null
      ? null
      : decodeBase64(message.trailEncrypted);
  }
  return message.trailJson ? encryptToBytes(message.trailJson) : null;
}

export function resolveTitleBytes(
  conversation: RestoredCoachConversation,
): Uint8Array<ArrayBuffer> {
  if (conversation.titleEncrypted !== undefined) {
    return decodeBase64(conversation.titleEncrypted);
  }
  return encryptToBytes(conversation.title ?? "");
}

export function resolveSummaryBytes(
  conversation: RestoredCoachConversation,
): Uint8Array<ArrayBuffer> | null {
  if (conversation.summaryEncrypted !== undefined) {
    return conversation.summaryEncrypted === null
      ? null
      : decodeBase64(conversation.summaryEncrypted);
  }
  // A portable file with no summary and one with an empty summary are the same
  // thing to a reader, and neither should write a zero-byte ciphertext.
  return conversation.summary ? encryptToBytes(conversation.summary) : null;
}

export function decodeBase64(encoded: string): Uint8Array<ArrayBuffer> {
  const decoded = Buffer.from(encoded, "base64");
  const bytes = new Uint8Array(new ArrayBuffer(decoded.byteLength));
  bytes.set(decoded);
  return bytes;
}
