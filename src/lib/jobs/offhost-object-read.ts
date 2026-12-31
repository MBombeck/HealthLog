/**
 * Reading an off-host object back, as a stream of its JSON.
 *
 * `decryptBackup` (`offhost-backup.ts`) answers one string, which the JSON of
 * a large record cannot be: 662 MB for an account of 1.25 million
 * measurements, past the longest string V8 allows (#1031).
 */
import { Buffer } from "node:buffer";
import { createDecipheriv } from "node:crypto";
import { Readable, pipeline } from "node:stream";
import { createGunzip } from "node:zlib";

import { decryptRawStream } from "@/lib/crypto";
import {
  ALGORITHM,
  asKeyRing,
  BACKUP_ENVELOPE_KEYED,
  BACKUP_ENVELOPE_PLAIN,
  BACKUP_ENVELOPE_STREAM,
  isKnownVersion,
  IV_LENGTH,
  keyById,
  MAGIC,
  offhostAad,
  openKeyed,
  openLeadingTag,
  PREAMBLE_LENGTH,
  TAG_LENGTH,
  withEachKey,
  type OffhostKeyRing,
} from "./offhost-backup";

/**
 * An off-host object held whole → a source of its JSON as byte chunks,
 * openable as often as needed. The tag is verified whole on the
 * compressed ciphertext before a source exists, exactly as `decryptBackup`
 * does; only the decompression is streamed.
 */
export function openBackupObject(
  buf: Buffer,
  keys: Buffer | OffhostKeyRing,
  objectKey?: string,
): () => AsyncIterable<Buffer> {
  const magic = buf.subarray(0, 4).toString("binary");
  const version = buf[PREAMBLE_LENGTH - 1];
  if (magic !== MAGIC || !isKnownVersion(version)) {
    throw new Error("Invalid backup envelope (bad magic or version)");
  }
  const ring = asKeyRing(keys);
  let plaintext: Buffer;
  if (version === BACKUP_ENVELOPE_KEYED) {
    plaintext = openKeyed(buf, ring, objectKey);
  } else if (version === BACKUP_ENVELOPE_STREAM) {
    plaintext = withEachKey(ring, (key) =>
      decryptRawStream(buf.subarray(PREAMBLE_LENGTH), key),
    );
  } else {
    plaintext = withEachKey(ring, (key) => openLeadingTag(buf, key));
  }
  if (version === BACKUP_ENVELOPE_PLAIN) {
    return () => Readable.from([plaintext]);
  }
  return () => Readable.from([plaintext]).pipe(createGunzip());
}

/** Enough bytes to hold a version-4 header, whatever its key id's length. */
const KEYED_HEADER_MAX = PREAMBLE_LENGTH + 1 + 255 + IV_LENGTH;

/**
 * An off-host object as it arrives → its JSON, holding neither.
 *
 * It releases plaintext before the tag, which stands at the end of the object,
 * has been checked, and throws after the last piece when it does not match.
 * So it is only for a caller that reports nothing and keeps nothing until the
 * whole stream has ended, as the restore drill does.
 *
 * Only version 4 is read this way. An older object is held whole: the nightly
 * job has long stopped writing them, and the drill reads the newest night.
 */
export async function* streamBackupObject(
  object: AsyncIterable<Uint8Array>,
  ring: OffhostKeyRing,
  objectKey: string,
): AsyncGenerator<Buffer> {
  const pieces = object[Symbol.asyncIterator]();
  let head = Buffer.alloc(0);
  while (head.length < KEYED_HEADER_MAX) {
    const next = await pieces.next();
    if (next.done) break;
    head = Buffer.concat([head, next.value]);
  }
  const rest = { [Symbol.asyncIterator]: () => pieces };
  if (
    head.subarray(0, 4).toString("binary") !== MAGIC ||
    head[PREAMBLE_LENGTH - 1] !== BACKUP_ENVELOPE_KEYED
  ) {
    const all = [head];
    for await (const piece of rest) all.push(Buffer.from(piece));
    yield* openBackupObject(Buffer.concat(all), ring, objectKey)();
    return;
  }

  const idEnd = PREAMBLE_LENGTH + 1 + head[PREAMBLE_LENGTH]!;
  const bodyStart = idEnd + IV_LENGTH;
  const decipher = createDecipheriv(
    ALGORITHM,
    keyById(ring, head.subarray(PREAMBLE_LENGTH + 1, idEnd).toString("latin1")),
    head.subarray(idEnd, bodyStart),
  );
  decipher.setAAD(offhostAad(objectKey));

  async function* gzipBytes(): AsyncGenerator<Buffer> {
    // The last sixteen bytes seen may be the tag, so they wait.
    let held = head.subarray(bodyStart);
    for await (const piece of rest) {
      held = Buffer.concat([held, piece]);
      const ready = held.length - TAG_LENGTH;
      if (ready <= 0) continue;
      yield decipher.update(held.subarray(0, ready));
      held = held.subarray(ready);
    }
    const ready = held.length - TAG_LENGTH;
    if (ready < 0) throw new Error("Streamed ciphertext is truncated");
    if (ready > 0) yield decipher.update(held.subarray(0, ready));
    decipher.setAuthTag(held.subarray(ready));
    yield decipher.final();
  }
  // An error on the way destroys the gunzip with it, so the loop throws it.
  yield* pipeline(Readable.from(gzipBytes()), createGunzip(), () => {});
}
