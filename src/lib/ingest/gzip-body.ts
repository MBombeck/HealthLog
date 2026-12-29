/**
 * A gzip request body for a phone's batch: the Health Connect batch, the Apple
 * Health measurement batch and the workout batch.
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
 *
 * `surface` is the prefix of the refusals' `errorCode`, so a client reads the
 * code of the route it called: `measurement.batch.gzip_invalid`.
 */
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

import { apiError } from "@/lib/api-response";
import { readBodyBytesCapped } from "@/lib/http/read-capped";

const gunzipAsync = promisify(gunzip);

/** The routes that take a gzip body, by the prefix of their error codes. */
export type GzipSurface =
  "health-connect.batch" | "measurement.batch" | "workout.batch";

const REFUSAL_CODES = {
  "health-connect.batch": {
    encoding: "health-connect.batch.encoding_unsupported",
    invalid: "health-connect.batch.gzip_invalid",
    tooLarge: "health-connect.batch.payload_too_large",
  },
  "measurement.batch": {
    encoding: "measurement.batch.encoding_unsupported",
    invalid: "measurement.batch.gzip_invalid",
    tooLarge: "measurement.batch.payload_too_large",
  },
  "workout.batch": {
    encoding: "workout.batch.encoding_unsupported",
    invalid: "workout.batch.gzip_invalid",
    tooLarge: "workout.batch.payload_too_large",
  },
} as const satisfies Record<GzipSurface, Record<string, string>>;

/** The request with a plain body, or the refusal. */
export type DecodedBody =
  { ok: true; request: Request } | { ok: false; error: Response };

export async function decodeGzipBody(
  request: Request,
  maxBytes: number,
  surface: GzipSurface,
): Promise<DecodedBody> {
  const codes = REFUSAL_CODES[surface];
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
        errorCode: codes.encoding,
      }),
    };
  }
  const tooLarge = () => ({
    ok: false as const,
    error: apiError(`Request body exceeds ${maxBytes} bytes`, 413, {
      errorCode: codes.tooLarge,
    }),
  });
  const malformed = () => ({
    ok: false as const,
    error: apiError("Invalid gzip body", 400, {
      errorCode: codes.invalid,
    }),
  });

  let compressed: Uint8Array;
  try {
    const read = await readBodyBytesCapped(request, maxBytes);
    if (!read.ok) return tooLarge();
    compressed = read.bytes;
  } catch {
    return malformed();
  }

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
