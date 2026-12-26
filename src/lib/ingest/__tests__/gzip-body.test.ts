import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { decodeGzipBody } from "../gzip-body";

const CAP = 64 * 1024;
const SURFACE = "measurement.batch";

async function codeOf(response: Response) {
  const body = (await response.json()) as { meta?: { errorCode?: string } };
  return body.meta?.errorCode;
}

function post(body: Uint8Array | string, encoding?: string) {
  const headers = new Headers({ "content-type": "application/json" });
  if (encoding !== undefined) headers.set("content-encoding", encoding);
  return new Request("http://localhost/api/health-connect/batch", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : new Uint8Array(body),
  });
}

describe("decodeGzipBody", () => {
  it("passes a plain body through untouched", async () => {
    const request = post('{"phase":"live"}');
    const decoded = await decodeGzipBody(request, CAP, SURFACE);
    expect(decoded.ok && decoded.request).toBe(request);
    const identity = post('{"phase":"live"}', "identity");
    const kept = await decodeGzipBody(identity, CAP, SURFACE);
    expect(kept.ok && kept.request).toBe(identity);
  });

  it("decompresses gzip into a plain JSON request", async () => {
    const decoded = await decodeGzipBody(
      post(gzipSync('{"phase":"live"}'), "GZIP"),
      CAP,
      SURFACE,
    );
    if (!decoded.ok) throw new Error("refused");
    expect(decoded.request.headers.get("content-encoding")).toBeNull();
    expect(decoded.request.headers.get("content-type")).toBe(
      "application/json",
    );
    expect(await decoded.request.json()).toEqual({ phase: "live" });
  });

  it("stops at the cap on what the body inflates to", async () => {
    const bomb = gzipSync(Buffer.alloc(CAP * 1024));
    expect(bomb.byteLength).toBeLessThan(CAP);
    const decoded = await decodeGzipBody(post(bomb, "gzip"), CAP, SURFACE);
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) expect(decoded.error.status).toBe(413);
  });

  it("takes a body exactly at the cap", async () => {
    const json = `{"a":"${"x".repeat(CAP - 8)}"}`;
    expect(json.length).toBe(CAP);
    const decoded = await decodeGzipBody(
      post(gzipSync(json), "gzip"),
      CAP,
      SURFACE,
    );
    expect(decoded.ok).toBe(true);
  });

  it("refuses a compressed body over the cap", async () => {
    const decoded = await decodeGzipBody(
      post(new Uint8Array(CAP + 1), "gzip"),
      CAP,
      SURFACE,
    );
    expect(!decoded.ok && decoded.error.status).toBe(413);
  });

  it("refuses a truncated or foreign stream 400 and another encoding 415", async () => {
    const whole = gzipSync('{"phase":"live","records":[]}');
    const cut = await decodeGzipBody(
      post(whole.subarray(0, 12), "gzip"),
      CAP,
      SURFACE,
    );
    expect(!cut.ok && cut.error.status).toBe(400);
    const junk = await decodeGzipBody(post("plain text", "gzip"), CAP, SURFACE);
    expect(!junk.ok && junk.error.status).toBe(400);
    const br = await decodeGzipBody(post(whole, "br"), CAP, SURFACE);
    expect(!br.ok && br.error.status).toBe(415);
    const twice = await decodeGzipBody(post(whole, "gzip, gzip"), CAP, SURFACE);
    expect(!twice.ok && twice.error.status).toBe(415);
  });

  it("names the calling route in every refusal", async () => {
    const whole = gzipSync("{}");
    const bomb = gzipSync(Buffer.alloc(CAP * 4));
    const cases = [
      [post(bomb, "gzip"), "payload_too_large"],
      [post("plain text", "gzip"), "gzip_invalid"],
      [post(whole, "br"), "encoding_unsupported"],
    ] as const;
    for (const [request, code] of cases) {
      const decoded = await decodeGzipBody(request, CAP, "workout.batch");
      if (decoded.ok) throw new Error("accepted");
      expect(await codeOf(decoded.error)).toBe(`workout.batch.${code}`);
    }
  });
});
