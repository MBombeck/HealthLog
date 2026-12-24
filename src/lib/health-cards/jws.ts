/**
 * Compact JWS for a SMART Health Card (#1437): header
 * `{"zip":"DEF","alg":"ES256","kid":…}`, payload minified JSON compressed with
 * raw DEFLATE (RFC 1951, no zlib wrapper), signature ES256 in the JOSE form
 * (r ‖ s, 64 bytes), every part base64url. Node's own crypto and zlib only.
 */
import { createPublicKey, sign, verify, type KeyObject } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";

import type { HealthCardPublicJwk } from "./signing-key";

export interface HealthCardJwsHeader {
  zip: "DEF";
  alg: "ES256";
  kid: string;
}

function b64url(data: Buffer | string): string {
  return Buffer.from(data).toString("base64url");
}

/** Sign a card payload. The payload is serialised without whitespace. */
export function signHealthCardJws(
  payload: unknown,
  key: { kid: string; privateKey: KeyObject },
): string {
  const header: HealthCardJwsHeader = {
    zip: "DEF",
    alg: "ES256",
    kid: key.kid,
  };
  const body = deflateRawSync(Buffer.from(JSON.stringify(payload), "utf8"), {
    level: 9,
  });
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(body)}`;
  const signature = sign("sha256", Buffer.from(signingInput, "ascii"), {
    key: key.privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${b64url(signature)}`;
}

/**
 * Verify a card against a public key set and return its header and payload,
 * or null when the signature does not hold. Used by the tests and by the
 * issue route's own check before anything leaves the server.
 */
export function verifyHealthCardJws(
  jws: string,
  keys: readonly HealthCardPublicJwk[],
): { header: HealthCardJwsHeader; payload: unknown } | null {
  const parts = jws.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  let header: HealthCardJwsHeader;
  try {
    header = JSON.parse(Buffer.from(h, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (header.alg !== "ES256" || header.zip !== "DEF") return null;
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const publicKey = createPublicKey({
    key: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y },
    format: "jwk",
  });
  const ok = verify(
    "sha256",
    Buffer.from(`${h}.${p}`, "ascii"),
    { key: publicKey, dsaEncoding: "ieee-p1363" },
    Buffer.from(s, "base64url"),
  );
  if (!ok) return null;
  const payload = JSON.parse(
    inflateRawSync(Buffer.from(p, "base64url")).toString("utf8"),
  );
  return { header, payload };
}
