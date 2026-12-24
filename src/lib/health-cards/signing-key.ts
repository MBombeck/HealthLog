/**
 * The instance's SMART Health Card signing key (#1437).
 *
 * ES256 over P-256, as the specification requires. The key is created on first
 * use, sealed at rest with `encryptBytes` under its own associated-data label
 * (fail closed: a key that does not open is an error, never a reason to sign
 * with something else), and registered in `src/lib/crypto/encrypted-columns.ts`
 * so the encryption-key rotation re-seals it.
 *
 * Rotation. The specification asks for a new signing key at least once a year
 * and for retired private keys to be destroyed, while the public half stays
 * published as long as the cards it signed matter. So the active key is
 * replaced by the first issue after it turns one year old (or by
 * `rotateHealthCardSigningKey`), the retired row loses its private key in the
 * same transaction, and its public JWK stays in `/.well-known/jwks.json`.
 *
 * Nothing here logs, annotates or returns the private key. The only exit for
 * it is `KeyObject`, used to sign and dropped.
 */
import {
  createHash,
  createPrivateKey,
  generateKeyPairSync,
  type KeyObject,
} from "node:crypto";

import { prisma } from "@/lib/db";
import { decryptBytes, encryptBytes } from "@/lib/crypto";
import { HEALTH_CARD_SIGNING_KEY_AAD } from "@/lib/crypto/encrypted-columns";

/** A public P-256 JWK as published in the key set. */
export interface HealthCardPublicJwk {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
  kid: string;
  use: "sig";
  alg: "ES256";
}

export interface ActiveSigningKey {
  kid: string;
  privateKey: KeyObject;
}

/** A key signs for a year; the first issue after that rotates it. */
export const SIGNING_KEY_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * RFC 7638 thumbprint of a P-256 public key: SHA-256 over the required members
 * in lexicographic order with no whitespace, base64url. This is the `kid`.
 */
export function jwkThumbprint(jwk: { crv: string; x: string; y: string }) {
  const canonical = `{"crv":"${jwk.crv}","kty":"EC","x":"${jwk.x}","y":"${jwk.y}"}`;
  return createHash("sha256").update(canonical).digest("base64url");
}

/** A fresh key pair, its public JWK and its sealed private half. */
export function generateSigningKeyMaterial(): {
  kid: string;
  publicJwk: HealthCardPublicJwk;
  privateKeyEncrypted: Buffer;
} {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const exported = publicKey.export({ format: "jwk" });
  if (!exported.x || !exported.y || exported.crv !== "P-256") {
    throw new Error("health card key generation produced no P-256 point");
  }
  const kid = jwkThumbprint({ crv: "P-256", x: exported.x, y: exported.y });
  const der = privateKey.export({ format: "der", type: "pkcs8" });
  return {
    kid,
    publicJwk: {
      kty: "EC",
      crv: "P-256",
      x: exported.x,
      y: exported.y,
      kid,
      use: "sig",
      alg: "ES256",
    },
    privateKeyEncrypted: encryptBytes(der, HEALTH_CARD_SIGNING_KEY_AAD),
  };
}

function openPrivateKey(sealed: Uint8Array): KeyObject {
  // `decryptBytes` throws on a wrong label, an unknown key id or a broken
  // payload; that throw is the fail-closed answer and propagates.
  const der = decryptBytes(Buffer.from(sealed), HEALTH_CARD_SIGNING_KEY_AAD);
  return createPrivateKey({ key: der, format: "der", type: "pkcs8" });
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "P2002"
  );
}

/**
 * Retire the active key (destroying its private half) and create its
 * successor, in one transaction. With no active key it only creates one.
 */
export async function rotateHealthCardSigningKey(now = new Date()) {
  const material = generateSigningKeyMaterial();
  await prisma.$transaction(async (tx) => {
    await tx.healthCardSigningKey.updateMany({
      where: { retiredAt: null },
      data: { retiredAt: now, privateKeyEncrypted: null },
    });
    await tx.healthCardSigningKey.create({
      data: {
        kid: material.kid,
        publicJwk: material.publicJwk as unknown as object,
        privateKeyEncrypted: new Uint8Array(material.privateKeyEncrypted),
      },
    });
  });
  invalidateJwksCache();
  return material.kid;
}

/**
 * The key to sign with now: the active one, created on first use and replaced
 * once it is a year old. Two requests racing to create the first key meet the
 * partial unique index; the loser reads the winner's key.
 */
export async function getActiveSigningKey(
  now = new Date(),
): Promise<ActiveSigningKey> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const active = await prisma.healthCardSigningKey.findFirst({
      where: { retiredAt: null },
      select: { kid: true, privateKeyEncrypted: true, createdAt: true },
    });
    const fresh =
      active &&
      active.privateKeyEncrypted &&
      now.getTime() - active.createdAt.getTime() < SIGNING_KEY_MAX_AGE_MS;
    if (fresh) {
      return {
        kid: active.kid,
        privateKey: openPrivateKey(active.privateKeyEncrypted!),
      };
    }
    try {
      await rotateHealthCardSigningKey(now);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Another request rotated first; read what it wrote.
    }
  }
  throw new Error("health card signing key could not be established");
}

// ── The published key set ───────────────────────────────────────────────────

const JWKS_CACHE_MS = 60_000;
let jwksCache: { at: number; keys: HealthCardPublicJwk[] } | null = null;

export function invalidateJwksCache(): void {
  jwksCache = null;
}

/** Only the five public members, whatever the stored JSON carries. */
function publicMembers(stored: unknown): HealthCardPublicJwk | null {
  if (typeof stored !== "object" || stored === null) return null;
  const jwk = stored as Record<string, unknown>;
  if (
    jwk.kty !== "EC" ||
    jwk.crv !== "P-256" ||
    typeof jwk.x !== "string" ||
    typeof jwk.y !== "string" ||
    typeof jwk.kid !== "string"
  ) {
    return null;
  }
  return {
    kty: "EC",
    crv: "P-256",
    x: jwk.x,
    y: jwk.y,
    kid: jwk.kid,
    use: "sig",
    alg: "ES256",
  };
}

/**
 * Every public key, active and retired, newest first. Rebuilt from the five
 * public members of each row, so a stray private member could never ride out.
 */
export async function publishedJwks(
  options: { fresh?: boolean } = {},
): Promise<{ keys: HealthCardPublicJwk[] }> {
  const nowMs = Date.now();
  if (!options.fresh && jwksCache && nowMs - jwksCache.at < JWKS_CACHE_MS) {
    return { keys: jwksCache.keys };
  }
  const rows = await prisma.healthCardSigningKey.findMany({
    orderBy: { createdAt: "desc" },
    select: { publicJwk: true },
  });
  const keys = rows
    .map((row) => publicMembers(row.publicJwk))
    .filter((jwk): jwk is HealthCardPublicJwk => jwk !== null);
  jwksCache = { at: nowMs, keys };
  return { keys };
}
