/**
 * The OpenAI Responses API wire: messages and tools in, a buffered reply out.
 * The Codex client (`codex-client.ts`, which reads the reply as a stream) and
 * the OpenAI client share it. OpenAI takes function calls from its newer
 * reasoning models on this API only:
 * https://developers.openai.com/api/docs/guides/migrate-to-responses
 */
import type {
  AiContentPart,
  AiMessage,
  AiProviderState,
  AiToolCall,
  AiToolDef,
  CompletionParams,
  CompletionResult,
} from "./types";
import { sanitiseBodyExcerpt } from "./openai-wire";

/** Who made a reasoning item; it is only readable where it was made. */
interface ResponsesOwner {
  providerType: AiProviderState["providerType"];
  model: string;
}

/** A Responses-API user/assistant content block. */
type ResponsesContentBlock =
  | { type: "input_text"; text: string }
  | { type: "input_image"; image_url: string; detail: "high" }
  | { type: "output_text"; text: string };

/** A Responses-API input item. */
type ResponsesInputItem =
  | {
      type: "message";
      role: "user" | "assistant";
      content: ResponsesContentBlock[];
    }
  | {
      type: "function_call";
      call_id: string;
      name: string;
      arguments: string;
    }
  | {
      type: "function_call_output";
      call_id: string;
      output: string;
    }
  // A reasoning item from an earlier round of the same turn, handed
  // back exactly as the stream delivered it (encrypted content included).
  | Record<string, unknown>;

/**
 * Map an `AiContentPart[]` body into Responses input content blocks. Text parts
 * on an assistant turn use `output_text` (Responses API requires it for
 * assistant replays); user turns use `input_text`. Image parts are user-only.
 */
function mapResponsesParts(
  parts: AiContentPart[],
  role: "user" | "assistant",
): ResponsesContentBlock[] {
  const textType: "input_text" | "output_text" =
    role === "assistant" ? "output_text" : "input_text";
  const out: ResponsesContentBlock[] = [];
  for (const part of parts) {
    if (part.type === "text") {
      out.push({ type: textType, text: part.text });
    } else if (part.type === "image") {
      out.push({
        type: "input_image",
        image_url: `data:${part.mediaType};base64,${part.dataBase64}`,
        detail: "high",
      });
    }
    // `document` (PDF) parts are not representable here (image-only wire).
  }
  return out;
}

/**
 * Build the Responses-API `input` array from the message turns. Tool-call /
 * tool-result turns map to the `function_call` / `function_call_output`
 * top-level items the Responses API expects; everything else is a `message`.
 * A text-only single user turn is byte-identical to the pre-refactor wire.
 */
export function buildResponsesInput(
  messages: AiMessage[],
  owner: ResponsesOwner,
): ResponsesInputItem[] {
  const items: ResponsesInputItem[] = [];
  for (const m of messages) {
    if (m.role === "tool") {
      items.push({
        type: "function_call_output",
        call_id: m.toolCallId ?? "",
        output: typeof m.content === "string" ? m.content : "",
      });
      continue;
    }
    // Assistant message replays MUST use `output_text`, not
    // `input_text` (Responses API; docs/codex-protocol-spec.md §2b). The
    // single-user-turn case never hit this — only the multi-round tool loop
    // replays a prior assistant turn — so the spec violation surfaced as a 400
    // exactly on the Coach tool-call path that broke in production. User turns
    // keep `input_text` / `input_image`.
    const textType: "input_text" | "output_text" =
      m.role === "assistant" ? "output_text" : "input_text";
    const content: ResponsesContentBlock[] =
      typeof m.content === "string"
        ? [{ type: textType, text: m.content }]
        : mapResponsesParts(m.content, m.role);
    // The reasoning items this round produced go back before its
    // message and function calls, unchanged: with `store: false` the server
    // keeps nothing, and a tool round that loses its reasoning items reasons
    // from scratch (https://developers.openai.com/cookbook/examples/responses_api/reasoning_items).
    // Only state this client produced for this slug is re-inserted; anything
    // else (another provider's state, a slug the chain walked away from) is
    // dropped, because an encrypted item is only readable where it was made.
    if (m.role === "assistant") {
      for (const item of ownReasoningItems(m.providerState, owner)) {
        items.push(item);
      }
    }
    items.push({ type: "message", role: m.role, content });
    if (m.role === "assistant" && m.toolCalls) {
      for (const tc of m.toolCalls) {
        items.push({
          type: "function_call",
          call_id: tc.id,
          name: tc.name,
          arguments: tc.arguments,
        });
      }
    }
  }
  return items;
}

/** The reasoning items of `state` when `owner` made it. */
function ownReasoningItems(
  state: AiProviderState | undefined,
  owner: ResponsesOwner,
): Record<string, unknown>[] {
  if (
    !state ||
    state.providerType !== owner.providerType ||
    state.model !== owner.model
  ) {
    return [];
  }
  return state.items.filter(
    (item): item is Record<string, unknown> =>
      item !== null &&
      typeof item === "object" &&
      (item as { type?: unknown }).type === "reasoning",
  );
}

/**
 * Map tool defs into the Responses `function` tool shape.
 *
 * The Responses-API function tool requires an explicit `strict`
 * field; omitting it is one documented cause of a 400 on a client-supplied
 * `tools` array. We send `strict: false` because the Coach tool schemas are
 * not authored to the strict-mode contract (which additionally demands
 * `additionalProperties: false` and every property in `required`). The
 * Chat Completions wire nests tools differently (`openai-wire.ts`).
 */
export function buildResponsesTools(tools: AiToolDef[]) {
  return tools.map((t) => ({
    type: "function" as const,
    name: t.name,
    description: t.description,
    strict: false,
    parameters: t.parameters,
  }));
}

/** The body of a buffered reply, as far as it is read. */
interface ResponsesJson {
  status?: string;
  error?: { code?: string; message?: string } | null;
  incomplete_details?: { reason?: string } | null;
  output?: Array<{
    type?: string;
    status?: string;
    id?: string;
    call_id?: string;
    name?: string;
    arguments?: string;
    encrypted_content?: string | null;
    content?: Array<{ type?: string; text?: string }>;
  }>;
  usage?: {
    total_tokens?: number;
    input_tokens_details?: { cached_tokens?: number };
    output_tokens_details?: { reasoning_tokens?: number };
  };
}

interface ResponsesReply {
  content: string;
  toolCalls: AiToolCall[] | undefined;
  /** Items the next round hands back; only those it can (`store: false`). */
  reasoningItems: Record<string, unknown>[];
  hadReasoning: boolean;
  finishReason: NonNullable<CompletionResult["finishReason"]>;
  tokensUsed: number | null;
  cachedInputTokens: number | null;
  reasoningTokens: number | null;
}

/**
 * Read a buffered reply. A call cut off at the budget is no call, and a 200
 * may still say the generation failed.
 */
export function readResponsesReply(
  json: ResponsesJson,
  model: string,
): ResponsesReply {
  if (json.status === "failed") {
    throw Object.assign(new Error("OpenAI response failed"), {
      httpStatus: 0,
      kind: "stream_failed",
      upstream: "openai",
      model,
      errorCode: json.error?.code ?? null,
      bodyExcerpt: sanitiseBodyExcerpt(json.error?.message ?? ""),
    });
  }
  const output = json.output ?? [];
  const reasoning = output.filter((item) => item.type === "reasoning");
  const calls = output
    .filter(
      (item) => item.type === "function_call" && item.status !== "incomplete",
    )
    .map((item) => ({
      id: item.call_id ?? item.id ?? "",
      name: item.name ?? "",
      arguments: item.arguments ?? "",
    }));
  return {
    content: output
      .filter((item) => item.type === "message")
      .flatMap((item) => item.content ?? [])
      .map((part) => (part.type === "output_text" ? (part.text ?? "") : ""))
      .join(""),
    toolCalls: calls.length > 0 ? calls : undefined,
    reasoningItems: reasoning.filter(
      (item) => typeof item.encrypted_content === "string",
    ),
    hadReasoning: reasoning.length > 0,
    finishReason:
      calls.length > 0
        ? "tool_calls"
        : json.incomplete_details?.reason === "max_output_tokens"
          ? "length"
          : "stop",
    tokensUsed: json.usage?.total_tokens ?? null,
    cachedInputTokens: json.usage?.input_tokens_details?.cached_tokens ?? null,
    reasoningTokens:
      json.usage?.output_tokens_details?.reasoning_tokens ?? null,
  };
}

/** The body of a buffered, stateless request. */
export function buildResponsesRequest(
  params: CompletionParams,
  owner: ResponsesOwner,
  request: {
    effort: string | null;
    maxOutputTokens: number;
    /** Ask for reasoning items the next round can hand back. */
    encryptedReasoning: boolean;
    cacheKey: string | null | undefined;
  },
): Record<string, unknown> {
  return {
    model: owner.model,
    instructions: params.system,
    input: buildResponsesInput(params.messages, owner),
    store: false,
    max_output_tokens: request.maxOutputTokens,
    ...(params.tools?.length
      ? {
          tools: buildResponsesTools(params.tools),
          tool_choice: params.toolChoice ?? "auto",
        }
      : {}),
    ...(request.effort ? { reasoning: { effort: request.effort } } : {}),
    ...(request.encryptedReasoning
      ? { include: ["reasoning.encrypted_content"] }
      : {}),
    ...(request.cacheKey ? { prompt_cache_key: request.cacheKey } : {}),
  };
}

/** A read reply as the call's result; `effort` is the level that was sent. */
export function responsesResult(
  reply: ResponsesReply,
  params: CompletionParams,
  owner: ResponsesOwner,
  effort: string | null,
): CompletionResult {
  if (params.reasoning) params.onReasoning?.({ kind: "done", text: "" });
  return {
    content: reply.content,
    tokensUsed: reply.tokensUsed,
    cachedInputTokens: reply.cachedInputTokens,
    model: owner.model,
    providerType: owner.providerType,
    ...(reply.toolCalls ? { toolCalls: reply.toolCalls } : {}),
    finishReason: reply.finishReason,
    ...(params.reasoning
      ? {
          reasoning: {
            summary: [],
            tokens: reply.reasoningTokens,
            ...(effort === null && params.reasoning.effort !== "off"
              ? { downgradedTo: "off" as const }
              : {}),
          },
        }
      : {}),
    ...(reply.reasoningItems.length > 0
      ? { providerState: { ...owner, items: reply.reasoningItems } }
      : {}),
  };
}
