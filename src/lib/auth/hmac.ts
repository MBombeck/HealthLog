import { createHmac } from "node:crypto";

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
