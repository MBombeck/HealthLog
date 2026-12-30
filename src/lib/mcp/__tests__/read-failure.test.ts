/**
 * A resource, a template (its read, its list, its completions) or a prompt
 * that throws tells the client a fixed sentence and tells the operator the
 * cause. Only a tool did: the SDK answered the others with the exception's own
 * message, before the route could see that anything had failed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const SECRET = "column users.secret_column does not exist (value: 4711)";
const event = vi.hoisted(() => ({
  setError: vi.fn(),
  getRequestId: () => "req-123",
}));
const annotate = vi.hoisted(() => vi.fn());
const refuse = vi.hoisted(() => ({ on: false }));

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/logging/context", () => ({ annotate, getEvent: () => event }));
vi.mock("../resources", async () => {
  const { McpRefusal } = await import("../tool-failure");
  const boom = async () => {
    if (refuse.on) throw new McpRefusal("The module is turned off.");
    throw new Error(SECRET);
  };
  const about = { title: "t", description: "d", mimeType: "application/json" };
  return {
    MCP_RESOURCES: [
      { ...about, name: "broken", uri: "healthlog://broken", read: boom },
    ],
    MCP_RESOURCE_TEMPLATES: [
      {
        ...about,
        name: "broken-item",
        uriTemplate: "healthlog://item/{id}",
        read: boom,
        list: boom,
        complete: { id: boom },
      },
    ],
  };
});
vi.mock("../prompts", () => ({
  MCP_PROMPTS: [
    {
      name: "broken_prompt",
      title: "t",
      description: "d",
      argsShape: {},
      run: async () => {
        throw new Error(SECRET);
      },
    },
  ],
}));

process.env.APP_URL = "http://localhost";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../server";

async function withClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const server = createMcpServer(
    {
      userId: "u-1",
      tokenId: "t-1",
      scopes: ["health:read"],
      binding: "u-1:t-1",
      canRead: true,
      canWrite: false,
    },
    "UTC",
  );
  const client = new Client({ name: "failure-test", version: "1.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  try {
    return await run(client);
  } finally {
    await client.close();
    await server.close();
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  refuse.on = false;
});

const CALLS: Record<string, (client: Client) => Promise<unknown>> = {
  resource: (c) => c.readResource({ uri: "healthlog://broken" }),
  template: (c) => c.readResource({ uri: "healthlog://item/7" }),
  prompt: (c) => c.getPrompt({ name: "broken_prompt" }),
};

describe("a failing read over MCP", () => {
  it.each(Object.keys(CALLS))(
    "%s: a fixed sentence out, the cause in the log",
    async (kind) => {
      const error = await withClient((c) =>
        CALLS[kind]!(c).then(
          () => null,
          (e: Error & { data?: unknown }) => e,
        ),
      );
      expect(error).not.toBeNull();
      expect(`${error!.message} ${JSON.stringify(error!.data)}`).not.toMatch(
        /secret_column|4711/,
      );
      expect(error!.data).toMatchObject({ requestId: "req-123" });
      expect((event.setError.mock.calls[0]![0] as Error).message).toBe(SECRET);
      expect(annotate).toHaveBeenCalledWith(
        expect.objectContaining({
          action: {
            name:
              kind === "prompt" ? "mcp.prompt.failed" : "mcp.resource.failed",
          },
        }),
      );
    },
  );

  it("one failing template neither breaks the listing nor a completion", async () => {
    await withClient(async (c) => {
      const { resources } = await c.listResources();
      expect(resources.map((r) => r.name)).toEqual(["broken"]);
      const { completion } = await c.complete({
        ref: { type: "ref/resource", uri: "healthlog://item/{id}" },
        argument: { name: "id", value: "a" },
      });
      expect(completion.values).toEqual([]);
    });
    expect(event.setError).toHaveBeenCalledTimes(2);
  });

  it("a refusal keeps its own words and is no failure", async () => {
    refuse.on = true;
    await expect(withClient(CALLS.resource!)).rejects.toThrow(
      "The module is turned off.",
    );
    expect(event.setError).not.toHaveBeenCalled();
  });
});
