/**
 * Structural guard: every AI feature gets its provider from the one resolver,
 * and the operator's key speaks the same wire as a personal key on the same
 * endpoint.
 *
 * #2159: the operator's key, set up with the setup's Gemini preset, read lab
 * reports while the Coach and the insights answered nothing. Same key, same
 * URL, saved as a personal gateway, everything worked. The resolution was
 * shared; the posture was not. The client decided "gateway or OpenAI" by the
 * chain tag, so the operator's slot spoke the `api.openai.com` dialect to
 * Google's endpoint: no reasoning field and no thinking room, and a thinking
 * model spent a short answer's whole allowance thinking. Document reading
 * asks for 8000 tokens and had room to spare.
 *
 * Pinned here:
 *   1. the only exported functions of `provider.ts` that hand out a provider
 *      are `resolveProviderChain` and `resolveProviderForTest`, and the second
 *      serves the connection test alone;
 *   2. the operator's key is opened for generation in `provider.ts` only (the
 *      admin routes show its last four characters and list its models);
 *   3. the gateway posture of an OpenAI-wire entry is one rule
 *      (`isOpenAIGatewayEntry`), read by the client and by the reasoning
 *      support the settings render, so neither can drift from the other.
 *
 * `ai-call-timeout-guard.test.ts` already holds that no client is built
 * outside `provider.ts`. `admin-gateway-posture.test.ts` proves the wire.
 *
 * Mutation check: put `return this.type === "openai-compatible"` back into
 * `OpenAIClient.isGateway`, export a third provider resolver from
 * `provider.ts`, or decrypt `adminAiKeyEncrypted` in a route: each goes red.
 */
import { describe, expect, it } from "vitest";

import {
  readSource,
  readSourceFolder,
  requireFloor,
  stripComments,
} from "./helpers/source-files";

/** One file's code without comments, anchored on what the guard watches. */
function code(rel: string, anchor: string): string {
  return stripComments(readSource(`src/${rel}`, anchor));
}

/** Every production source file under `src`, without comments. */
function productionSources(): Array<[string, string]> {
  return readSourceFolder("src", {
    floor: 1000,
    include: (rel) =>
      !rel.includes("__tests__/") &&
      !rel.startsWith("generated/") &&
      !/\.test\.tsx?$/.test(rel),
  }).map(([rel, text]) => [rel, stripComments(text)]);
}

describe("one provider resolution for every AI feature", () => {
  it("provider.ts hands out providers through two resolvers only", () => {
    const source = code("lib/ai/provider.ts", "resolveProviderChain");
    const exported = requireFloor(
      "exported functions of provider.ts",
      [...source.matchAll(/export\s+(?:async\s+)?function\s+(\w+)/g)].map(
        (m) => m[1],
      ),
      5,
    );
    const resolvers = exported.filter((name) => /^resolveProvider/.test(name));
    expect(resolvers.sort()).toEqual([
      "resolveProviderAvailability",
      "resolveProviderChain",
      "resolveProviderForTest",
    ]);
    // The availability read is presence only: it returns no provider.
    expect(source).toMatch(
      /function resolveProviderAvailability\([^)]*\)\s*:\s*Promise<\{\s*aiAvailable/,
    );
  });

  it("the connection test is the only caller of resolveProviderForTest", () => {
    const callers = productionSources()
      .filter(
        ([rel, text]) =>
          rel !== "lib/ai/provider.ts" &&
          /\bresolveProviderForTest\b/.test(text),
      )
      .map(([rel]) => rel);
    expect(callers).toEqual(["app/api/ai/test/route.ts"]);
  });

  it("the operator's key is opened for generation in provider.ts only", () => {
    const opening =
      /\b(?:decrypt|openStoredKey)\(\s*[\w.?]*adminAiKeyEncrypted\b/g;
    const hits = productionSources().flatMap(([rel, text]) =>
      [...text.matchAll(opening)].map(() => rel),
    );
    requireFloor("openings of adminAiKeyEncrypted", hits, 4);
    // The admin settings show the key's last four characters; the provider
    // health card lists the endpoint's models. Neither generates.
    expect([...new Set(hits)].sort()).toEqual([
      "app/api/admin/ai-settings/route.ts",
      "app/api/admin/provider-health/route.ts",
      "lib/ai/provider.ts",
    ]);
  });

  it("the gateway posture is one rule for the client and the settings", () => {
    const client = code("lib/ai/openai-client.ts", "isGateway");
    expect(client).toMatch(
      /get isGateway\(\)\s*:\s*boolean\s*\{\s*return isOpenAIGatewayEntry\(this\.type,\s*this\.config\.baseUrl\);?\s*\}/,
    );
    const support = code("lib/ai/reasoning/support.ts", "reasoningSupport");
    expect(support).toMatch(
      /case "admin-key":\s*\{\s*if \(isOpenAIGatewayEntry\(providerType,\s*opts\.baseUrl\)\)/,
    );
    const resolve = code(
      "lib/ai/reasoning/resolve.ts",
      "reasoningSupportForChainEntry",
    );
    expect(resolve).toMatch(/baseUrl:\s*config\.adminBaseUrl/);
  });
});
