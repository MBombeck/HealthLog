import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { compactVerify, importJWK } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { _resetCryptoCacheForTests, decryptBytes } from "@/lib/crypto";
import { HEALTH_CARD_SIGNING_KEY_AAD } from "@/lib/crypto/encrypted-columns";

import { signHealthCardJws, verifyHealthCardJws } from "../jws";
import { generateSigningKeyMaterial, jwkThumbprint } from "../signing-key";

const KEY_A = "a".repeat(64);

beforeEach(() => {
  vi.stubEnv("ENCRYPTION_KEYS", "");
  vi.stubEnv("ENCRYPTION_ACTIVE_KEY_ID", "");
  vi.stubEnv("ENCRYPTION_KEY", KEY_A);
  _resetCryptoCacheForTests();
});
afterEach(() => {
  vi.unstubAllEnvs();
  _resetCryptoCacheForTests();
});

function material() {
  const m = generateSigningKeyMaterial();
  const der = decryptBytes(m.privateKeyEncrypted, HEALTH_CARD_SIGNING_KEY_AAD);
  return {
    ...m,
    privateKey: createPrivateKey({ key: der, format: "der", type: "pkcs8" }),
  };
}

describe("the signing key material", () => {
  it("is P-256 with the RFC 7638 thumbprint as kid and no private member", () => {
    const m = material();
    expect(m.publicJwk).toMatchObject({
      kty: "EC",
      crv: "P-256",
      use: "sig",
      alg: "ES256",
    });
    expect(m.kid).toBe(jwkThumbprint(m.publicJwk));
    expect(m.publicJwk.kid).toBe(m.kid);
    expect(Object.keys(m.publicJwk).sort()).toEqual(
      ["alg", "crv", "kid", "kty", "use", "x", "y"].sort(),
    );
  });

  it("matches the thumbprint of the RFC 7638 reference construction", () => {
    // Independent of our helper: jose computes the same thumbprint.
    return import("jose").then(async ({ calculateJwkThumbprint }) => {
      const m = material();
      expect(
        await calculateJwkThumbprint({
          kty: "EC",
          crv: "P-256",
          x: m.publicJwk.x,
          y: m.publicJwk.y,
        }),
      ).toBe(m.kid);
    });
  });

  it("is sealed: the stored bytes do not open without the label", () => {
    const m = generateSigningKeyMaterial();
    expect(() => decryptBytes(m.privateKeyEncrypted)).toThrow();
    expect(() => decryptBytes(m.privateKeyEncrypted, "other/label")).toThrow();
  });
});

describe("the compact JWS", () => {
  const payload = {
    iss: "https://h.example",
    nbf: 1_700_000_000,
    vc: { type: ["https://smarthealth.cards#health-card"] },
  };

  it("has the DEF/ES256/kid header and a raw-DEFLATE payload", () => {
    const m = material();
    const jws = signHealthCardJws(payload, m);
    const [h, p, s] = jws.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({
      zip: "DEF",
      alg: "ES256",
      kid: m.kid,
    });
    expect(
      JSON.parse(inflateRawSync(Buffer.from(p, "base64url")).toString()),
    ).toEqual(payload);
    expect(Buffer.from(s, "base64url")).toHaveLength(64);
    expect(jws).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  });

  it("verifies with an independent JOSE implementation", async () => {
    const m = material();
    const jws = signHealthCardJws(payload, m);
    const key = await importJWK(m.publicJwk, "ES256");
    const { protectedHeader } = await compactVerify(jws, key);
    expect(protectedHeader.kid).toBe(m.kid);
  });

  it("verifies against the key set and fails on any other key or a change", () => {
    const m = material();
    const other = material();
    const jws = signHealthCardJws(payload, m);
    expect(verifyHealthCardJws(jws, [m.publicJwk])?.payload).toEqual(payload);
    expect(verifyHealthCardJws(jws, [other.publicJwk])).toBeNull();
    const [h, p, s] = jws.split(".");
    const flipped = s[0] === "A" ? "B" : "A";
    expect(
      verifyHealthCardJws(`${h}.${p}.${flipped}${s.slice(1)}`, [m.publicJwk]),
    ).toBeNull();
  });

  it("does not verify a card from a key generated elsewhere under the same kid", () => {
    const m = material();
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const forged = signHealthCardJws(payload, { kid: m.kid, privateKey });
    expect(verifyHealthCardJws(forged, [m.publicJwk])).toBeNull();
  });
});
