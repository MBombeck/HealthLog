/**
 * What a model is told when a tool, a resource or a prompt fails, and what the
 * operator is told.
 *
 * A tool that threw was answered by the MCP SDK with the exception's own
 * message as the result text, so a database failure reached the model, and
 * through it the person's chat, as Prisma's prose: the query shape, the
 * column names, sometimes a value from the record. That text is for the
 * operator. The model gets a fixed sentence it can relay, a stable code to
 * branch on, and the request id that finds the event in the log; the
 * exception goes to the wide event, through the same redaction every other
 * error takes.
 *
 * The resource, template and prompt callbacks have no error result of their
 * own: the SDK answers whatever they throw with its message, before the route
 * sees it, so {@link guarded} throws the fixed sentence in its place. A refusal
 * meant for the model (a module that is off) is an {@link McpRefusal} and keeps
 * its words.
 */
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";

import { annotate, getEvent } from "@/lib/logging/context";
import { describeError } from "@/lib/logging/describe-error";

/** The code a failed tool call carries in its MCP result (not an HTTP `meta.errorCode`). */
export const MCP_TOOL_FAILED = "mcp.tool.failed";

/** What a caller may be told in the thrower's own words. */
export class McpRefusal extends Error {}

type Surface = "tool" | "resource" | "prompt";

/** Record the failure for the operator; answers the request id, if any. */
function recordFailure(
  surface: Surface,
  name: string,
  error: unknown,
): string | null {
  const evt = getEvent();
  if (evt) {
    evt.setError(error);
    annotate({
      action: { name: `mcp.${surface}.failed` },
      meta: { [surface]: name },
    });
  } else {
    // The stdio entrypoint runs outside a request, and stderr is its log.
    console.error(
      `HealthLog MCP: ${surface} ${name} failed`,
      describeError(error),
    );
  }
  return evt?.getRequestId() ?? null;
}

/**
 * Run a resource or prompt callback. A failure is recorded and leaves as the
 * fixed sentence; with `fallback` it leaves as that instead, for the listings
 * and completions, where one failing template would take the others with it.
 */
export async function guarded<T>(
  surface: Exclude<Surface, "tool">,
  name: string,
  run: () => T | Promise<T>,
  fallback?: T,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof McpRefusal || error instanceof McpError) throw error;
    const requestId = recordFailure(surface, name, error);
    if (fallback !== undefined) return fallback;
    throw new McpError(
      ErrorCode.InternalError,
      `The ${name} ${surface} could not be read. Try again later; if it keeps failing, the operator can find the failure by its request id.`,
      { code: `mcp.${surface}.failed`, ...(requestId ? { requestId } : {}) },
    );
  }
}

/** Record a prompt section that failed while the rest of the prompt stands. */
export function recordSectionFailure(name: string, error: unknown): void {
  recordFailure("prompt", name, error);
}

export function toolFailure(
  toolName: string,
  error: unknown,
): {
  isError: true;
  content: Array<{ type: "text"; text: string }>;
} {
  const requestId = recordFailure("tool", toolName, error);
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({
          error: {
            code: MCP_TOOL_FAILED,
            message: `The ${toolName} tool could not complete this request. Try again later; if it keeps failing, the operator can find the failure by its request id.`,
            ...(requestId ? { requestId } : {}),
          },
        }),
      },
    ],
  };
}
