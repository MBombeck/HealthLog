import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Verify HMAC-SHA256 signature for external ingest.
 * Signature format: "sha256=<hex>"
 * The signature is computed over the raw request body using the API token as the key.
 */
export function verifyHmacSignature(
  body: string,
  signature: string,
  secret: string,
): boolean {
  const prefix = "sha256=";
  if (!signature.startsWith(prefix)) return false;

  const receivedHex = signature.slice(prefix.length);
  const expectedHex = createHmac("sha256", secret).update(body).digest("hex");

  try {
    return timingSafeEqual(
      Buffer.from(receivedHex, "hex"),
      Buffer.from(expectedHex, "hex"),
    );
  } catch {
    return false;
  }
}

const MIN_HMAC_KEY_LENGTH = 32;

/**
 * Whether a secret is still the example file's public text ("... openssl rand
 * ...") instead of a generated value. Everybody can read that text, so a key
 * made of it protects nothing.
 */
export function isPlaceholderSecret(value: string | undefined): boolean {
  return /openssl|^\s*<.*>\s*$/i.test(value ?? "");
}

/**
 * `API_TOKEN_HMAC_KEY`, the one loader for everything keyed with it. Set and
 * at least 32 characters, or it throws, like the encryption-key loader in
 * `src/lib/crypto.ts`.
 */
export function apiTokenHmacKey(): string {
  const key = process.env.API_TOKEN_HMAC_KEY;
  if (!key) {
    throw new Error("API_TOKEN_HMAC_KEY env var must be set");
  }
  if (key.length < MIN_HMAC_KEY_LENGTH) {
    throw new Error(
      `API_TOKEN_HMAC_KEY must be at least ${MIN_HMAC_KEY_LENGTH} characters, got ${key.length}. ` +
        "Generate a strong key with `openssl rand -hex 32` and update the environment before restarting.",
    );
  }
  return key;
}

/** Hash an API token for storage (HMAC-SHA256 under `API_TOKEN_HMAC_KEY`). */
export function hashToken(token: string): string {
  return createHmac("sha256", apiTokenHmacKey()).update(token).digest("hex");
}
