/**
 * The off-host reader the restore drill uses: what the nightly job wrote comes
 * back byte for byte, whatever pieces the bucket sends it in, a changed byte
 * fails it wherever it sits, and an object is never held whole.
 */
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";

import {
  asKeyRing,
  encryptBackup,
  uploadEncryptedBackup,
  type S3Like,
} from "../offhost-backup";
import { streamBackupObject } from "../offhost-object-read";

const KEY = randomBytes(32);
const NAME = "2026-06-01/user-abc.json.enc";

async function written(pieces: string[]): Promise<Buffer> {
  const held: Buffer[] = [];
  const s3 = {
    putStream: async (_key: string, body: Readable) => {
      for await (const piece of body) held.push(Buffer.from(piece));
    },
  } as unknown as S3Like;
  await uploadEncryptedBackup(s3, NAME, KEY, async (write) => {
    for (const piece of pieces) await write(piece);
  });
  return Buffer.concat(held);
}

function* cut(object: Buffer, size: number): Generator<Buffer> {
  for (let at = 0; at < object.length; at += size) {
    yield object.subarray(at, at + size);
  }
}

async function read(
  object: AsyncIterable<Uint8Array>,
  key = KEY,
  name = NAME,
): Promise<string> {
  const out: Buffer[] = [];
  for await (const piece of streamBackupObject(object, asKeyRing(key), name)) {
    out.push(piece);
  }
  return Buffer.concat(out).toString("utf8");
}

describe("streamBackupObject", () => {
  // Random text, so the object is long enough to be cut inside its body.
  const json = JSON.stringify({ a: randomBytes(3000).toString("hex"), b: "ä" });

  it.each([1, 7, 16, 17, 1000, 1_000_000])(
    "reads what the nightly job wrote, in pieces of %i bytes",
    async (size) => {
      const object = await written([json]);
      expect(await read(Readable.from(cut(object, size)))).toBe(json);
    },
  );

  it("reads an object of an earlier version", async () => {
    const object = encryptBackup(json, KEY);
    expect(await read(Readable.from(cut(object, 100)))).toBe(json);
  });

  it("fails on a changed byte in the body and in the closing tag", async () => {
    const object = await written([json]);
    for (const at of [
      object.length >> 1,
      object.length - 17,
      object.length - 1,
    ]) {
      const changed = Buffer.from(object);
      changed[at]! ^= 0x01;
      await expect(
        read(Readable.from(cut(changed, 500))),
        `byte ${at} of ${object.length}`,
      ).rejects.toThrow();
    }
  });

  it("fails on a cut object, another key and another object's name", async () => {
    const object = await written([json]);
    for (const keep of [3, 20, object.length - 1, object.length - 16]) {
      await expect(
        read(Readable.from(cut(object.subarray(0, keep), 500))),
        `${keep} bytes`,
      ).rejects.toThrow();
    }
    const whole = () => Readable.from(cut(object, 500));
    await expect(read(whole(), randomBytes(32))).rejects.toThrow(
      /off-host key/,
    );
    await expect(read(whole(), KEY, "2026-06-01/user-b")).rejects.toThrow();
  });

  it("passes on a download that breaks off", async () => {
    const object = await written([json]);
    async function* broken() {
      yield object.subarray(0, 1000);
      throw new Error("connection reset");
    }
    await expect(read(broken())).rejects.toThrow("connection reset");
  });

  it("hands on what it has before the object has arrived", async () => {
    const object = await written([
      randomBytes(4_000_000).toString("base64"),
      randomBytes(4_000_000).toString("base64"),
    ]);
    let sent = 0;
    async function* download() {
      for (const piece of cut(object, 64 * 1024)) {
        sent += piece.length;
        yield piece;
      }
    }
    let first = 0;
    for await (const piece of streamBackupObject(
      download(),
      asKeyRing(KEY),
      NAME,
    )) {
      expect(piece.length).toBeGreaterThan(0);
      if (first === 0) first = sent;
    }
    expect(sent).toBe(object.length);
    // Held whole, the first piece would come only once everything had.
    expect(first).toBeLessThan(object.length / 4);
  });
});
