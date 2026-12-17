import { NextRequest, NextResponse } from "next/server";
import { apiHandler } from "@/lib/api-handler";
import { annotate, getEvent } from "@/lib/logging/context";
import {
  applyWebhookRateLimit,
  processWhoopNotification,
  timingSafeStringEqual,
  verifyWhoopSignature,
  whoopSigningSecretFor,
} from "@/lib/whoop/webhook-handler";
import { readBodyCapped } from "@/lib/http/read-capped";

/**
 * WHOOP webhook entrypoint (v1.11.0). Mirrors the Withings path-segment
 * secret shape and adds the HMAC body-signature verification WHOOP supports.
 *
 * Auth, in order — every leg short-circuits with no work done on failure:
 *   1. per-source rate limit (BEFORE secret verify — DoS floor);
 *   2. path-segment secret `timingSafeStringEqual` against
 *      `WHOOP_WEBHOOK_SECRET` (scrubbed from logs by `PATH_SECRET_PATHS`);
 *   3. HMAC body signature `timingSafeEqual` over the RAW request bytes +
 *      a stale-timestamp reject. WHOOP keys it with the client secret of the
 *      app the webhook is registered on, and every user brings their own app,
 *      so the key is looked up from the `user_id` the body names. Until that
 *      check passes the parsed body only selects the key; nothing is synced
 *      or deleted.
 *
 * The path segment keeps the secret out of the reverse-proxy `query_string`
 * access-log column; the HMAC binds the request body so a captured URL alone
 * can't forge a delivery.
 */
interface RouteContext {
  params: Promise<{ token: string }>;
}

async function verifyTokenSegment(token: string | undefined): Promise<boolean> {
  const expected = process.env.WHOOP_WEBHOOK_SECRET;
  if (!expected) {
    getEvent()?.addWarning("WHOOP_WEBHOOK_SECRET not configured");
    return false;
  }
  if (!token) return false;
  return timingSafeStringEqual(expected, token);
}

export const POST = apiHandler(
  async (request: NextRequest, context: RouteContext) => {
    annotate({ action: { name: "whoop.webhook" } });

    // (1) Rate-limit BEFORE any secret / signature work.
    const limited = await applyWebhookRateLimit(request);
    if (limited) return limited;

    // (2) Path-segment secret.
    const { token } = await context.params;
    if (!(await verifyTokenSegment(token))) {
      return NextResponse.json({ status: "unauthorized" }, { status: 401 });
    }

    // (3) HMAC body signature over the RAW bytes. Read the body as text
    // exactly once — `request.json()` would consume it and defeat the
    // signature check.
    const capped = await readBodyCapped(request, 256 * 1024);
    if (!capped.ok) {
      // Cap the body before the HMAC walk and JSON.parse — legitimate
      // webhook payloads are tiny.
      return NextResponse.json(
        { status: "payload_too_large" },
        { status: 413 },
      );
    }
    const rawBody = capped.text;
    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ status: "ignored" }, { status: 200 });
    }
    if (typeof body !== "object" || body === null) {
      return NextResponse.json({ status: "ignored" }, { status: 200 });
    }
    const userId = (body as { user_id?: unknown }).user_id;
    if (typeof userId !== "number" && typeof userId !== "string") {
      annotate({ action: { name: "whoop.webhook.ignored" } });
      return NextResponse.json({ status: "ignored" }, { status: 200 });
    }

    // An account that is not connected here has no key to check against.
    // Answer as `processWhoopNotification` does for an unknown user, so WHOOP
    // stops retrying, and do nothing.
    const secret = await whoopSigningSecretFor(String(userId));
    if (!secret) {
      annotate({ action: { name: "whoop.webhook.unknown_user" } });
      return NextResponse.json({ status: "unknown_user" }, { status: 200 });
    }
    if (
      !verifyWhoopSignature({
        rawBody,
        signature: request.headers.get("X-WHOOP-Signature"),
        timestamp: request.headers.get("X-WHOOP-Signature-Timestamp"),
        secret,
      })
    ) {
      annotate({ action: { name: "whoop.webhook.bad_signature" } });
      return NextResponse.json({ status: "unauthorized" }, { status: 401 });
    }

    return processWhoopNotification(body);
  },
);
