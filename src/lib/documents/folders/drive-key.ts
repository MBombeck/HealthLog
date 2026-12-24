/**
 * A Google service account key (#1617): read once on save, sealed at rest,
 * and turned into a signed assertion with Node's own crypto. No Google SDK.
 *
 * Only three fields of the JSON key are kept: the account's address, the key
 * id and the private key. Everything else in the file is ignored, the
 * `token_uri` above all: the token endpoint is a constant here, so a key file
 * cannot send its own signed assertion, or anything after it, to a host of its
 * choosing.
 *
 * The sealed value is decrypted only in {@link openServiceAccountKey}, for one
 * read of one folder, and never logged, returned or written to a backup.
 */
import { createPrivateKey, sign, type KeyObject } from "node:crypto";

import { decrypt, encrypt } from "@/lib/crypto";

/** Google's OAuth 2.0 token endpoint, the assertion's audience. */
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
/** Read only, and only what the service account can see. */
export const DRIVE_READONLY_SCOPE =
  "https://www.googleapis.com/auth/drive.readonly";
/** A key file is a few kilobytes; anything far larger is not one. */
export const SERVICE_ACCOUNT_KEY_MAX_BYTES = 16 * 1024;

const SERVICE_ACCOUNT_EMAIL =
  /^[a-z0-9-]{1,63}@[a-z0-9.-]{1,200}\.gserviceaccount\.com$/;
const KEY_ID = /^[a-f0-9]{16,64}$/;

export interface ServiceAccountKey {
  clientEmail: string;
  privateKeyId: string | null;
  privateKeyPem: string;
}

export type KeyParseResult =
  | { ok: true; key: ServiceAccountKey }
  | { ok: false; reason: "invalid_json" | "not_service_account" | "bad_key" };

/**
 * Read a service account key as Google hands it out (the downloaded JSON).
 * Refuses anything that is not a service account key with a usable RSA
 * private key; the reason never repeats any of the file's content.
 */
export function parseServiceAccountKey(raw: string): KeyParseResult {
  if (raw.length > SERVICE_ACCOUNT_KEY_MAX_BYTES) {
    return { ok: false, reason: "invalid_json" };
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, reason: "invalid_json" };
  }
  const record = body as Record<string, unknown>;
  if (record.type !== "service_account") {
    return { ok: false, reason: "not_service_account" };
  }
  const email =
    typeof record.client_email === "string"
      ? record.client_email.trim().toLowerCase()
      : "";
  if (!SERVICE_ACCOUNT_EMAIL.test(email)) {
    return { ok: false, reason: "not_service_account" };
  }
  const pem = typeof record.private_key === "string" ? record.private_key : "";
  if (!privateKeyFrom(pem)) return { ok: false, reason: "bad_key" };
  const keyId =
    typeof record.private_key_id === "string" &&
    KEY_ID.test(record.private_key_id)
      ? record.private_key_id
      : null;
  return {
    ok: true,
    key: { clientEmail: email, privateKeyId: keyId, privateKeyPem: pem },
  };
}

function privateKeyFrom(pem: string): KeyObject | null {
  if (!pem.includes("PRIVATE KEY")) return null;
  try {
    const key = createPrivateKey(pem);
    return key.asymmetricKeyType === "rsa" ? key : null;
  } catch {
    return null;
  }
}

export function sealServiceAccountKey(key: ServiceAccountKey): string {
  return encrypt(JSON.stringify(key));
}

/**
 * The sealed key, or null when it cannot be read back. A decryption failure
 * (a key id the server no longer holds) throws, as every encrypted read does;
 * a value that decrypts to something else reads as no key.
 */
export function openServiceAccountKey(
  sealed: string,
): ServiceAccountKey | null {
  const parsed = JSON.parse(decrypt(sealed)) as Partial<ServiceAccountKey>;
  if (
    typeof parsed.clientEmail !== "string" ||
    typeof parsed.privateKeyPem !== "string"
  ) {
    return null;
  }
  return {
    clientEmail: parsed.clientEmail,
    privateKeyId:
      typeof parsed.privateKeyId === "string" ? parsed.privateKeyId : null,
    privateKeyPem: parsed.privateKeyPem,
  };
}

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

/**
 * The signed JWT the token endpoint exchanges for an access token (RFC 7523,
 * RS256), valid for an hour from `now`.
 */
export function signAssertion(
  key: ServiceAccountKey,
  now: Date = new Date(),
): string {
  const iat = Math.floor(now.getTime() / 1000);
  const header = {
    alg: "RS256",
    typ: "JWT",
    ...(key.privateKeyId ? { kid: key.privateKeyId } : {}),
  };
  const claims = {
    iss: key.clientEmail,
    scope: DRIVE_READONLY_SCOPE,
    aud: GOOGLE_TOKEN_URL,
    iat,
    exp: iat + 3600,
  };
  const input = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  const privateKey = privateKeyFrom(key.privateKeyPem);
  if (!privateKey) throw new Error("service account key is not usable");
  const signature = sign("RSA-SHA256", Buffer.from(input), privateKey);
  return `${input}.${base64url(signature)}`;
}
