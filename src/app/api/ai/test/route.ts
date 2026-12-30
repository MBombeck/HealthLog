import type { NextRequest } from "next/server";
import { apiHandler, requireAuth } from "@/lib/api-handler";
import {
  resolveProviderForTest,
  AITestConfigError,
  type AITestOverride,
} from "@/lib/ai/provider";
import {
  singleUserTurn,
  type AIProvider,
  type AiToolDef,
} from "@/lib/ai/types";
import {
  apiError,
  apiSuccess,
  apiValidationError,
  safeJson,
  sanitiseZodIssues,
} from "@/lib/api-response";
import { checkRateLimit } from "@/lib/rate-limit";
import { annotate } from "@/lib/logging/context";
import {
  buildDateKey,
  reconcileSpend,
  reserveBudget,
  resolveCostOwner,
  resolveDailyCap,
} from "@/lib/ai/coach/budget";
import { aiTestOverrideSchema } from "@/lib/validations/ai-provider";
import {
  AI_PROVIDER_NONE_ERROR_CODE,
  AI_UNAVAILABLE_ERROR_CODE,
} from "@/lib/ai/capabilities/types";
import { loadAssistantSwitches } from "@/lib/feature-flags";
import { AI_BUDGETS } from "@/lib/ai/ai-budgets";
import { providerMessageOf } from "@/lib/ai/provider-error-message";

/**
 * The master switch's refusal code. The connection test sends a fixed prompt
 * and no health data, so it belongs to no capability; it answers to the
 * operator's master switch alone, under the `assistant.disabled.<switch>`
 * template with the master's own name (`enabled`) as the last segment.
 */
const MASTER_SWITCH = "enabled";
const AI_TEST_MASTER_DISABLED_CODE = `assistant.disabled.${MASTER_SWITCH}`;

/** The daily AI budget refusal's code. */
const AI_TEST_BUDGET_CODE = "ai.budget.exceeded";

/**
 * Output ceiling of the probe below: a Coach turn's, so the probe sends what
 * real use sends. A model that thinks before it answers (every Gemini 3 and 4
 * model, which cannot switch thinking off, and OpenAI's o-series) spends its
 * thinking from this same allowance; the former 32 tokens ran out before the
 * answer began, and a working provider tested as broken. Also what the ledger
 * reserves, so it reserves what the call can actually spend.
 */
const AI_TEST_MAX_TOKENS = AI_BUDGETS.coach.maxTokens;

/** A tool that does nothing, to ask whether a request may carry one. */
const PROBE_TOOL: AiToolDef = {
  name: "report_ready",
  description: "Report that the connection works.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
};

/**
 * #2321 — the Coach's requests carry tools, and a model may answer plain text
 * and still refuse those. Resolves to the tokens spent; throws with
 * `kind: "tools_refused"` when the provider refused the request.
 */
async function probeTools(provider: AIProvider): Promise<number> {
  if (provider.supportsTools === false) return 0;
  try {
    const result = await provider.generateCompletion({
      ...singleUserTurn({
        system: "You are a connection-test responder.",
        user: "Call report_ready.",
        temperature: 0,
        maxTokens: AI_TEST_MAX_TOKENS,
      }),
      tools: [PROBE_TOOL],
    });
    return result.tokensUsed ?? 0;
  } catch (e) {
    const err = e as Error & { httpStatus?: number; kind?: string };
    // An answer without text still took the request.
    if (err.kind === "empty_response" || err.kind === "reasoning_only") {
      return 0;
    }
    const status = err.httpStatus ?? 0;
    if (status >= 400 && status < 500 && ![401, 403, 429].includes(status)) {
      err.kind = "tools_refused";
    }
    throw err;
  }
}

/**
 * Daily ceiling on connection tests per user.
 *
 * The 5/min bucket alone bounded burst rate but nothing cumulative: sustained,
 * it permits ~7 200 probes/day, and with an empty body this route resolves the
 * SAME chain generation uses — which can be the operator's own credential. That
 * is unmetered operator spend on a surface that exists to answer "are my
 * settings right?". A person checks that a handful of times after editing a
 * provider; 50 is far above real use and far below anything that matters on the
 * bill.
 */
const AI_TEST_DAILY_LIMIT = 50;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export const dynamic = "force-dynamic";

export const POST = apiHandler(async (request: NextRequest) => {
  const { user, authMethod } = await requireAuth();
  annotate({ action: { name: "ai.test" } });

  // With the operator's master switch off no AI call leaves this server, and
  // the connection test is an AI call. A switch set that could not be read
  // fails closed, like every capability does.
  // (403, not the usual 503 for `ai.unavailable`: this route never answers
  // 5xx, because a proxy rewrites a 5xx into an HTML page the settings form
  // cannot parse. See the catch below.)
  const switches = await loadAssistantSwitches();
  if (switches === null) {
    return apiError("AI is unavailable right now", 403, {
      errorCode: AI_UNAVAILABLE_ERROR_CODE,
      reason: "check_failed",
    });
  }
  if (!switches.enabled) {
    annotate({ action: { name: "ai.test.operator_disabled" } });
    return apiError("AI is turned off on this server", 403, {
      errorCode: AI_TEST_MASTER_DISABLED_CODE,
      reason: "operator_disabled",
    });
  }

  const rl = await checkRateLimit(`ai-test:${user.id}`, 5, 60_000);
  if (!rl.allowed) return apiError("Too many test requests", 429);

  // Cumulative ceiling on top of the burst bucket — see AI_TEST_DAILY_LIMIT.
  const daily = await checkRateLimit(
    `ai-test-daily:${user.id}`,
    AI_TEST_DAILY_LIMIT,
    ONE_DAY_MS,
  );
  if (!daily.allowed) {
    annotate({ action: { name: "ai.test.daily_limit" } });
    return apiError("Too many test requests today", 429);
  }

  // Body is optional. Empty body → behaves like before (test the saved
  // config). Non-empty body → tests the unsaved selection without
  // mutating the user row. Plaintext keys never persist.
  let override: AITestOverride = {};
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (contentLength > 0) {
    const { data, error } = await safeJson<unknown>(request, {
      maxBytes: 64 * 1024,
    });
    if (error) return error;
    const parsed = aiTestOverrideSchema.safeParse(data);
    if (!parsed.success) {
      return apiValidationError(
        "Invalid override payload",
        sanitiseZodIssues(parsed.error.issues),
        422,
      );
    }
    override = parsed.data;
  }

  let provider;
  try {
    provider = await resolveProviderForTest(user.id, override);
  } catch (e) {
    if (e instanceof AITestConfigError) {
      // #1417 — the code names what is missing; without it the page could
      // only show the generic "some entries were not accepted" sentence.
      annotate({
        action: { name: "ai.test.config_refused" },
        meta: { error_code: e.errorCode },
      });
      return apiError(e.message, e.status, { errorCode: e.errorCode });
    }
    throw e;
  }

  if (provider.type === "none") {
    return apiError("No AI provider configured", 422, {
      errorCode: AI_PROVIDER_NONE_ERROR_CODE,
      reason: "no_provider",
    });
  }

  // Meter the probe on the same daily ledger every other AI surface writes to,
  // so operator-key spend from this route is visible rather than invisible.
  // `admin-key` is the operator's own credential and draws the operator
  // ceiling; an override names the caller's own key, and every other resolved
  // type is the user's own egress, so those draw the user-plan ceiling.
  const dateKey = await buildDateKey(user.id);
  const reservation = await reserveBudget(
    user.id,
    AI_TEST_MAX_TOKENS,
    dateKey,
    resolveDailyCap([
      {
        providerType: provider.type === "admin-key" ? "admin-openai" : "local",
      },
    ]),
    resolveCostOwner([
      {
        providerType: provider.type === "admin-key" ? "admin-openai" : "local",
      },
    ]),
    "coach",
  );
  if (!reservation.allowed) {
    annotate({ action: { name: "ai.test.budget_exceeded" } });
    return apiError("Daily AI budget exhausted", 429, {
      errorCode: AI_TEST_BUDGET_CODE,
    });
  }

  // What the first call cost, once it answered: the tool probe after it may
  // still fail, and that first call is paid for all the same.
  let spent = 0;
  try {
    const result = await provider.generateCompletion(
      singleUserTurn({
        system: "You are a connection-test responder.",
        user: 'Reply with the JSON object {"ok": true} and nothing else.',
        temperature: 0,
        maxTokens: AI_TEST_MAX_TOKENS,
        // The probe asks for a JSON object — keep the OpenAI / Codex strict
        // JSON mode it relied on before the response_format gate landed.
        responseFormat: "json",
      }),
    );

    spent = result.tokensUsed ?? reservation.reserved;
    const toolTokens = await probeTools(provider);

    await reconcileSpend(
      user.id,
      reservation.reserved,
      result.tokensUsed === null
        ? reservation.reserved
        : result.tokensUsed + toolTokens,
      dateKey,
      0,
      {
        servedBy: provider.type === "admin-key" ? "admin-openai" : "local",
        reservedOwner: reservation.owner,
      },
    );

    return apiSuccess({
      ok: true,
      providerType: result.providerType,
      model: result.model,
      tokensUsed: result.tokensUsed,
      sample: result.content.slice(0, 200),
    });
  } catch (e) {
    // audit: do not return provider error message + bodyExcerpt to the
    // client (leaks provider URL / partial keys / internal headers).
    // Log full details server-side for the operator and respond with a
    // categorised, generic reason.
    const err = e as Error & {
      httpStatus?: number;
      bodyExcerpt?: string;
      kind?: string;
    };
    // A call that failed reported no usage, so a provider that is simply
    // misconfigured doesn't burn the caller's ledger while they fix it.
    const servedBy = provider.type === "admin-key" ? "admin-openai" : "local";
    await reconcileSpend(user.id, reservation.reserved, spent, dateKey, 0, {
      servedBy: spent === 0 ? null : servedBy,
      reservedOwner: reservation.owner,
    });
    annotate({
      meta: {
        ai_test_error: err.message.slice(0, 500),
        ai_test_status: err.httpStatus ?? null,
        ai_test_body_excerpt: err.bodyExcerpt?.slice(0, 500) ?? null,
        ai_test_provider: provider.type,
      },
    });
    // This route MUST NEVER return a 5xx. A 5xx origin response is
    // rewritten by Cloudflare / the reverse proxy to its own HTML error
    // page, so the browser's `res.json()` crashes with
    // `Unexpected token '<', "<!DOCTYPE "` (Safari: "The string did not
    // match the expected pattern"). That is exactly the failure an
    // operator hit re-authenticating a provider whose token came back as
    // an invalidated-session 500. We always reply 200 with a categorised,
    // secret-free `{ ok:false, reason }` the client can show verbatim.
    const { reasonCode, reason } = classifyTestFailure(err);
    const providerMessage = messageForAdmin(user, authMethod, err.bodyExcerpt);
    return apiSuccess({
      ok: false,
      providerType: provider.type,
      reasonCode,
      reason,
      // v1.28.28 (#470) — the upstream status (secret-free) so the client
      // can localise "rejected the request (HTTP 400)" with the real number.
      // The client's 0 sentinel (an answer without text) is no status.
      httpStatus: err.httpStatus || null,
      ...(providerMessage ? { providerMessage } : {}),
    });
  }
});

/**
 * The provider's own words ("model not found", "credits depleted") are what
 * an operator needs to fix a setup, and the only one who can fix the
 * operator's key is an admin. So they reach an admin on a cookie session (the
 * transport `requireAdmin` accepts), sanitised; everyone else keeps the
 * category alone.
 */
function messageForAdmin(
  user: { role: string },
  authMethod: string,
  bodyExcerpt: string | undefined,
): string | null {
  return user.role === "ADMIN" && authMethod === "cookie"
    ? providerMessageOf(bodyExcerpt)
    : null;
}

/**
 * Stable, machine-readable failure categories. The client maps each to a
 * localised string; the English `reason` stays as a fallback for any
 * legacy / unmapped code. Secret-free by construction.
 */
type TestFailureCode =
  | "credentials"
  | "rate_limited"
  | "server_error"
  | "bad_request"
  | "tools_refused"
  | "unreachable";

/**
 * Map an upstream provider failure to a human-readable, secret-free
 * reason string. Distinguishes credential/auth, rate-limit, provider
 * server-error and network/timeout classes. A 5xx whose body carries an
 * auth signal (invalidated session token, expired key, "sign in again")
 * is reclassified as a credential failure — that is the shape the
 * operator's re-auth produced, where the gateway answered 500 instead of
 * the expected 401.
 */
function classifyTestFailure(
  err: Error & { httpStatus?: number; bodyExcerpt?: string; kind?: string },
): { reasonCode: TestFailureCode; reason: string } {
  const status = err.httpStatus ?? 0;
  if (err.kind === "tools_refused") {
    return {
      reasonCode: "tools_refused",
      reason:
        "The model answers, but refuses the tools the Coach needs. Choose another model for the Coach.",
    };
  }
  // The provider answered, with no text in it: a request it accepted, so a
  // model or budget matter, never connectivity.
  if (err.kind === "empty_response" || err.kind === "reasoning_only") {
    return {
      reasonCode: "bad_request",
      reason:
        "The provider answered, but without any text. Check the model name.",
    };
  }
  const haystack = `${err.message} ${err.bodyExcerpt ?? ""}`;
  const looksLikeAuth =
    /authentication|invalidated|expired|sign in again|api key/i.test(haystack);

  if (status === 401 || status === 403 || (status >= 500 && looksLikeAuth)) {
    return {
      reasonCode: "credentials",
      reason:
        "Provider rejected the credentials. Re-authenticate in AI settings.",
    };
  }
  if (status === 429) {
    return {
      reasonCode: "rate_limited",
      reason: "Provider rate-limited the request. Try again shortly.",
    };
  }
  if (status >= 500) {
    return {
      reasonCode: "server_error",
      reason: "The AI provider returned a server error.",
    };
  }
  // v1.28.28 (#470) — any other 4xx (400 / 404 / 405 / 415 / 422, …) means
  // the endpoint ANSWERED and rejected the request shape or model name. The
  // old lump into "unreachable" sent operators debugging connectivity when
  // the fix was the model field or a gateway's parameter strictness.
  if (status >= 400 && status < 500) {
    return {
      reasonCode: "bad_request",
      reason: `The provider rejected the request (HTTP ${status}). The endpoint answered, so this is a request-shape or model-name problem, not connectivity.`,
    };
  }
  return {
    reasonCode: "unreachable",
    reason: "Could not reach the AI provider.",
  };
}
