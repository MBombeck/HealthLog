/**
 * `POST /api/ingest/openscale?user=1`: weigh-ins live from openScale-sync's
 * webhook, so nobody has to export a CSV by hand.
 *
 * The token is a readings token in the `Authorization` header, which the app
 * has a field for; `user` names the one openScale user the address takes
 * (`@/lib/ingest/openscale/user`). The mapping and the ids are the CSV
 * import's, the write is the measurement reconciler's.
 *
 * The statuses follow what the app does with them: it shows the first 200
 * characters of any refusal, keeps the change and sends it again, and stops
 * sending after three refusals in a row. So whatever a person can set right
 * (the token, the number) is refused with a sentence that says how, a fault
 * that may pass is a 503, and a value no retry can save is counted in a 200.
 */
import { NextRequest } from "next/server";

import { apiHandler, isScopedCredential, requireAuth } from "@/lib/api-handler";
import {
  apiError,
  apiSuccess,
  apiValidationError,
  getClientIp,
  sanitiseZodIssues,
} from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { auditLog } from "@/lib/auth/audit";
import { withIngestAdmission } from "@/lib/ingest/admission";
import {
  openMessage,
  receiveInTurn,
  type OpenscaleMessage,
} from "@/lib/ingest/openscale/receive";
import {
  listOpenscaleUsers,
  openscaleUserOfToken,
  rememberOpenscaleUser,
} from "@/lib/ingest/openscale/user";
import { annotate } from "@/lib/logging/context";
import { MEASUREMENTS_WRITE_SCOPE } from "@/lib/measurements/scopes";
import { checkRateLimit } from "@/lib/rate-limit";
import { resolveStoredTimezone } from "@/lib/tz/resolver";
import {
  OPENSCALE_WEBHOOK_MAX_BYTES,
  openscaleWebhookQuerySchema,
  openscaleWebhookSchema,
} from "@/lib/validations/openscale-webhook";

// The app replays what it kept one weigh-in at a time, at most 500.
const RATE_LIMIT_MAX = 600;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;

export const POST = apiHandler(withIngestAdmission(postOpenscale));

async function postOpenscale(request: NextRequest): Promise<Response> {
  const auth = await requireAuth(MEASUREMENTS_WRITE_SCOPE, {
    writeBucket: "own",
  });
  const { user } = auth;
  // The rows belong to the token that wrote them, so a session or a full
  // token cannot post here.
  if (auth.authMethod !== "bearer" || !isScopedCredential(auth)) {
    return refuse(
      "Use a readings token from Settings, not a sign-in or a full token.",
      403,
      { errorCode: "ingest.openscale.token_required" },
    );
  }

  const rl = await checkRateLimit(
    `ingest:openscale:${user.id}`,
    RATE_LIMIT_MAX,
    RATE_LIMIT_WINDOW_MS,
  );
  if (!rl.allowed) return apiError("Too many requests, try again later", 429);

  const parsed = await parseJsonBody(request, openscaleWebhookSchema, {
    maxBytes: OPENSCALE_WEBHOOK_MAX_BYTES,
    action: "ingest.openscale.invalid",
    countIssues: true,
    errorCode: "ingest.openscale.invalid",
    message: "This is not a message from openScale-sync.",
  });
  if (!parsed.ok) return parsed.error;
  const message = openMessage(parsed.data);
  if (message.unreadable > 0 && message.weighIns.length === 0) {
    return refuse("This is not a weigh-in from openScale-sync.", 422, {
      errorCode: "ingest.openscale.invalid",
    });
  }

  // On the Bearer path the token's id rides `session.id`.
  const tokenId = auth.session.id;
  const chosen = await chosenUser(request, message, user.id, tokenId);
  if (!chosen.ok) return chosen.refusal;

  const turn = await receiveInTurn(
    { userId: user.id, tokenId, openscaleUser: chosen.user },
    message,
    { tz: await resolveStoredTimezone(user.timezone) },
  );
  if (!turn.ran) {
    return refuse(
      "HealthLog is still storing the last sync, try again in a minute.",
      503,
      { errorCode: "ingest.openscale.unavailable" },
    );
  }
  const { answer, outcomes, failed } = turn.result;

  if (!chosen.known && answer.weighIns > 0) {
    await rememberOpenscaleUser(user.id, tokenId, chosen.user);
  }

  // Counts only: never a value, a time or a name.
  const { skippedByReason, ...stored } = outcomes;
  const { event, weighIns, otherUsers, skipped } = answer;
  const counts = { event, weighIns, otherUsers, skipped, ...stored };
  if (message.event !== "test") {
    await auditLog("ingest.openscale", {
      userId: user.id,
      ipAddress: getClientIp(request),
      details: { ...counts, failed, skippedByReason },
    });
  }
  annotate({
    action: { name: "ingest.openscale" },
    meta: { ...counts, failed, skipped_by_reason: skippedByReason },
  });
  if (failed > 0) {
    // What was stored is found again on the next try.
    return apiError("Not everything could be stored, try again later", 503, {
      errorCode: "ingest.openscale.unavailable",
    });
  }
  return apiSuccess(answer);
}

function refuse(
  message: string,
  status: number,
  { errorCode }: { errorCode: string },
): Response {
  annotate({
    action: { name: "ingest.openscale" },
    meta: { outcome: errorCode },
  });
  return apiError(message, status, { errorCode });
}

/** The one openScale user this address and token take, or the refusal. */
async function chosenUser(
  request: NextRequest,
  message: OpenscaleMessage,
  userId: string,
  tokenId: string,
): Promise<
  { ok: true; user: number; known: boolean } | { ok: false; refusal: Response }
> {
  const sent = message.users.size > 0 ? listOpenscaleUsers(message.users) : "";
  const query = openscaleWebhookQuerySchema.safeParse({
    user: request.nextUrl.searchParams.get("user") || undefined,
  });
  if (!query.success) {
    const errorCode = "ingest.openscale.user_required";
    annotate({
      action: { name: "ingest.openscale" },
      meta: { outcome: errorCode },
    });
    return {
      ok: false,
      refusal: apiValidationError(
        sent
          ? `Add ?user= and your openScale user number to the address. This phone sent: ${sent}`
          : "Add ?user=1 to the address, with the number of your openScale user.",
        sanitiseZodIssues(query.error.issues, {
          schema: openscaleWebhookQuerySchema,
        }),
        422,
        { errorCode },
      ),
    };
  }
  const { user } = query.data;
  const held = await openscaleUserOfToken(userId, tokenId);
  if (held !== null && held !== user) {
    return {
      ok: false,
      refusal: refuse(
        `This token already takes openScale user ${held}. Create a token of its own for user ${user}.`,
        409,
        { errorCode: "ingest.openscale.other_user" },
      ),
    };
  }
  // A wrong number would leave every weigh-in out and look like success, so
  // until the first one is stored the number has to fit.
  if (
    held === null &&
    message.weighIns.length > 0 &&
    !message.users.has(user)
  ) {
    return {
      ok: false,
      refusal: refuse(
        `No weigh-in of openScale user ${user} yet. This phone sent: ${sent}`,
        422,
        { errorCode: "ingest.openscale.unknown_user" },
      ),
    };
  }
  return { ok: true, user, known: held !== null };
}
