/**
 * The secret Telegram sends back with every update, the one value both ends
 * of the webhook read: the registration hands it over (`secret_token`), the
 * route compares it.
 *
 * Nobody has to set it. Without a usable `TELEGRAM_WEBHOOK_SECRET` it is
 * derived from `API_TOKEN_HMAC_KEY` under its own label, so every container
 * of an instance gets the same value and nothing is stored. A value outside
 * Telegram's alphabet (a base64 secret with `+` or `/`) would be refused at
 * registration, so the derived one stands in for it as well. When either
 * variable changes, the refresh at the next start registers the new value
 * (`telegram-webhook-state.ts`).
 *
 * Null while `API_TOKEN_HMAC_KEY` still holds the example file's text: anybody
 * could derive the same value and send taps in a person's name.
 */
import { hashToken, isPlaceholderSecret } from "@/lib/auth/hmac";
import { envValue } from "@/lib/env";

/** Telegram: "Only characters A-Z, a-z, 0-9, _ and - are allowed", 1 to 256. */
const TELEGRAM_SECRET = /^[A-Za-z0-9_-]{1,256}$/;

const LABEL = "healthlog:telegram-webhook:v1";

export function telegramWebhookSecret(): string | null {
  const own = envValue("TELEGRAM_WEBHOOK_SECRET") ?? "";
  if (TELEGRAM_SECRET.test(own)) return own;
  return isPlaceholderSecret(process.env.API_TOKEN_HMAC_KEY)
    ? null
    : hashToken(LABEL);
}
