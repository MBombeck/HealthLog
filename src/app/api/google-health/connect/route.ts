import { apiHandler, requireAuth } from "@/lib/api-handler";
import {
  setConnectStateCookie,
  startOAuthConnect,
} from "@/lib/integrations/oauth-kit/connect-start";
import { annotate } from "@/lib/logging/context";
import { checkRateLimit } from "@/lib/rate-limit";
import { NextRequest, NextResponse } from "next/server";

/**
 * Redirect the user to the Google OAuth consent page for the Google Health
 * integration (v1.26.0).
 *
 * Mirrors the WHOOP connect route with PKCE added: a fully-random
 * base64url state nonce backed by a 10-minute `GoogleHealthOAuthState` ledger
 * row carries the `(nonce → userId)` mapping AND the PKCE `code_verifier`, so
 * neither the user id nor the verifier ever travels in the OAuth `state` param
 * (which can land in request logs / network captures). The httpOnly + Secure
 * cookie carries JUST the nonce; the callback resolves the user via the row's
 * `userId` and reads the verifier off the same row.
 *
 * Rate-limited per user (10 calls / 60 s) so a logged-in session can't spam
 * ledger rows for the full 10-min TTL window. Every refusal redirects (not
 * JSON) because the entry point is a browser navigation: the rate limit, a
 * missing or undecryptable client app, a redirect URI the configuration
 * cannot produce, and a failed state write each land on the settings page
 * with a `reason` the card turns into a message.
 */
const CONNECT_RATE_LIMIT = 10;
const CONNECT_WINDOW_MS = 60_000;

export const GET = apiHandler(async (req: NextRequest) => {
  const { user } = await requireAuth();
  annotate({ action: { name: "google_health.connect" } });

  const rl = await checkRateLimit(
    `google-health:connect:${user.id}`,
    CONNECT_RATE_LIMIT,
    CONNECT_WINDOW_MS,
  );
  if (!rl.allowed) {
    annotate({ action: { name: "google_health.connect.rate_limited" } });
    return NextResponse.redirect(
      new URL(
        "/settings/integrations?googleHealth=error&reason=rate_limited",
        req.url,
      ),
    );
  }

  const started = await startOAuthConnect("google-health", user.id);
  if (!started.ok) {
    // Every refusal goes back to the settings page with its reason, so the
    // card names what to fix (save the app, set an https public URL) instead
    // of the browser landing on a JSON envelope.
    annotate({
      action: { name: "google_health.connect.refused" },
      meta: { reason: started.reason },
    });
    return NextResponse.redirect(
      new URL(
        `/settings/integrations?googleHealth=error&reason=${started.reason}`,
        req.url,
      ),
    );
  }

  return setConnectStateCookie(
    NextResponse.redirect(started.authorizationUrl),
    started.cookie,
  );
});
