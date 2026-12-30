/**
 * What a refused request teaches the Local and the OpenAI-compatible gateway
 * clients, in one place for both.
 *
 * Only an HTTP 400 (or 422 for sampling / JSON refusals) that names a field
 * the request carried teaches anything: `max_tokens` where the model takes
 * `max_completion_tokens` (#1304, `isMaxTokensRejection`, learned per endpoint
 * and model), the reasoning field (`isReasoningParameterRejection`, learned
 * per endpoint and model), `seed` (`isSeedRejection`, learned per endpoint:
 * Gemini's endpoint has no such field), `temperature` / sampling controls
 * (#2325, `isSamplingRejection`, learned per endpoint and model) or the JSON
 * flag (`isResponseFormatRejection`, learned per endpoint). The JSON flag is
 * checked last, so a body that names another field never switches JSON mode
 * off. Whether the call then sends the lesser request is the client's, inside
 * its request budget (`request-hops.ts`).
 *
 * Server-only.
 */
import { annotate } from "@/lib/logging/context";

import {
  isResponseFormatRejection,
  rememberJsonModeDialect,
} from "./json-dialect";
import {
  isChatCompletionsRejection,
  isMaxTokensRejection,
  isSeedRejection,
  rememberChatCompletionsRefused,
  rememberMaxTokensRefused,
  rememberSeedRefused,
  rememberTemperatureRefused,
} from "./openai-capabilities";
import { learnReasoningFieldRefused } from "./reasoning/answerless";
import {
  isReasoningParameterRejection,
  type ReasoningDialectKey,
} from "./reasoning/dialect-cache";

export type RefusalLesson =
  "api" | "budget" | "reasoning" | "seed" | "temperature" | "json" | null;

const SAMPLING_PARAMS = /\b(?:temperature|top_p|sampling)\b/i;

/**
 * #2325 — true when a 400 or 422 says the endpoint or model refuses sampling
 * controls (`temperature`, `top_p`, `sampling`). Reuses the reasoning
 * parameter refusal parser, so a 400 that merely echoes "temperature" from
 * user content or carries it only inside the model name does not match.
 */
export function isSamplingRejection(
  status: number,
  body: string,
  model: string,
): boolean {
  if (status !== 400 && status !== 422) return false;
  return isReasoningParameterRejection(400, body, SAMPLING_PARAMS, model);
}

export function learnFromRefusal(args: {
  status: number;
  body: string;
  model: string;
  /** The reasoning field the request carried, or `null` for none. */
  reasoning: {
    sent: string;
    key: ReasoningDialectKey;
    provider: string;
    /** The parameter names this endpoint's refusals use. */
    names: RegExp;
  } | null;
  /** The endpoint, when the request carried the JSON flag. */
  json: { endpoint: string; action: string } | null;
  /** The endpoint, when the request carried `max_tokens` it could drop. */
  budget: { endpoint: string } | null;
  /** The endpoint, when the request carried `seed` (absent: none sent). */
  seed?: { endpoint: string } | null;
  /** The endpoint, when the request carried `temperature` (absent: none sent). */
  temperature?: { endpoint: string } | null;
  /** The endpoint, when the request went to Chat Completions (#2321). */
  chat?: { endpoint: string } | null;
}): RefusalLesson {
  const { reasoning, json, budget, seed, temperature, chat } = args;
  // First: this refusal may name the reasoning field too, and the other API
  // takes it.
  if (
    chat &&
    isChatCompletionsRejection(chat.endpoint, args.status, args.body)
  ) {
    rememberChatCompletionsRefused(chat.endpoint, args.model);
    annotate({
      action: { name: "ai.compat.responsesApi" },
      meta: { httpStatus: args.status },
    });
    return "api";
  }
  if (budget && isMaxTokensRejection(args.status, args.body)) {
    rememberMaxTokensRefused(budget.endpoint, args.model);
    annotate({
      action: { name: "ai.compat.tokenBudgetField" },
      meta: { field: "max_completion_tokens", httpStatus: args.status },
    });
    return "budget";
  }
  if (
    reasoning &&
    isReasoningParameterRejection(
      args.status,
      args.body,
      reasoning.names,
      args.model,
    )
  ) {
    learnReasoningFieldRefused(
      reasoning.key,
      reasoning.provider,
      reasoning.sent,
    );
    return "reasoning";
  }
  if (seed && isSeedRejection(args.status, args.body)) {
    rememberSeedRefused(seed.endpoint);
    annotate({
      action: { name: "ai.compat.seedRefused" },
      meta: { httpStatus: args.status },
    });
    return "seed";
  }
  if (temperature && isSamplingRejection(args.status, args.body, args.model)) {
    rememberTemperatureRefused(temperature.endpoint, args.model);
    annotate({
      action: { name: "ai.compat.temperatureRefused" },
      meta: { httpStatus: args.status },
    });
    return "temperature";
  }
  if (json && isResponseFormatRejection(args.status, args.body)) {
    rememberJsonModeDialect(json.endpoint, "none");
    annotate({
      action: { name: json.action },
      meta: { dialect: "none", httpStatus: args.status },
    });
    return "json";
  }
  return null;
}
