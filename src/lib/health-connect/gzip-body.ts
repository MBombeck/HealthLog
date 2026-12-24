/**
 * A gzip request body for the Health Connect batch (capability `gzip`).
 *
 * The phone may send `Content-Encoding: gzip`; heart-rate JSON packs eight to
 * ten times smaller, which spares mobile data and battery. The body is read
 * here into an ordinary request with the decompressed JSON, so the route's
 * own reader (`parseJsonBody`: content type, size cap, JSON, schema) runs on
 * it unchanged.
 *
 * Two caps, both `maxBytes`: the compressed body as it is read, and the
 * decompressed output, which zlib stops producing the moment it passes the
 * cap (`maxOutputLength`). A small body that inflates past the cap is refused
 * 413 after at most `maxBytes` of output, never inflated in full. No other
 * encoding is taken: 415.
 *
 * The idempotency fingerprint is taken over the bytes as sent, before this
 * runs. The phone keys a batch by the SHA-256 of its uncompressed JSON and
 * resends the same compressed bytes on a retry (gzip without a timestamp is
 * deterministic), so a retry lands in the same cell. A retry that changed its
 * encoding meets a body mismatch and runs uncached, which writes nothing
 * twice: every row the batch writes is keyed by its record id.
 */
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

import { apiError } from "@/lib/api-response";

const gunzipAsync = promisify(gunzip);

/** The request with a plain body, or the refusal. */
export type DecodedBody =
  { ok: true; request: Request } | { ok: false; error: Response };

/** Read at most `maxBytes` of the body; `null` past the cap. */
async function readBytes(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

export async function decodeGzipBody(
  request: Request,
  maxBytes: number,
): Promise<DecodedBody> {
  const encoding = (request.headers.get("content-encoding") ?? "")
    .trim()
    .toLowerCase();
  if (encoding === "" || encoding === "identity") {
    return { ok: true, request };
  }
  if (encoding !== "gzip") {
    return {
      ok: false,
      error: apiError("Content-Encoding must be gzip or none", 415, {
        errorCode: "health-connect.batch.encoding_unsupported",
      }),
    };
  }
  const tooLarge = () => ({
    ok: false as const,
    error: apiError(`Request body exceeds ${maxBytes} bytes`, 413),
  });
  const malformed = () => ({
    ok: false as const,
    error: apiError("Invalid gzip body", 400, {
      errorCode: "health-connect.batch.gzip_invalid",
    }),
  });

  let compressed: Uint8Array | null;
  try {
    compressed = await readBytes(request, maxBytes);
  } catch {
    return malformed();
  }
  if (compressed === null) return tooLarge();

  let plain: Buffer;
  try {
    plain = await gunzipAsync(compressed, { maxOutputLength: maxBytes });
  } catch (error) {
    // Past the output cap zlib stops and names it; anything else is a
    // stream that is not gzip, cut short, or corrupt.
    const code = (error as { code?: unknown }).code;
    return code === "ERR_BUFFER_TOO_LARGE" ? tooLarge() : malformed();
  }

  const headers = new Headers(request.headers);
  headers.delete("content-encoding");
  headers.set("content-length", String(plain.byteLength));
  return {
    ok: true,
    request: new Request(request.url, {
      method: request.method,
      headers,
      body: new Uint8Array(plain),
    }),
  };
}
