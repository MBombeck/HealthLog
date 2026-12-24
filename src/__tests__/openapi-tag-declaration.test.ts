/**
 * Every tag an operation carries is declared in the document's `tags`.
 *
 * Sixteen tags were used on operations and never declared, so a renderer
 * grouped them after the declared ones, in no set order. The declared list is
 * the order the reference reads in.
 *
 * Mutation check: drop `{ name: "Seizures" }` from `tags` in
 * `src/lib/openapi/registry.ts` and this fails naming it.
 */
import { describe, expect, it } from "vitest";

import { buildOpenApiDocument } from "@/lib/openapi/registry";
import { requireFloor } from "./helpers/source-files";

describe("the contract declares every tag it uses", () => {
  const doc = buildOpenApiDocument() as unknown as {
    tags?: Array<{ name: string }>;
    paths: Record<string, Record<string, { tags?: string[] } | unknown>>;
  };

  it("each operation's tags are in the document's tag list", () => {
    const declared = new Set((doc.tags ?? []).map((tag) => tag.name));
    const used = new Set<string>();
    for (const item of Object.values(doc.paths)) {
      for (const op of Object.values(item)) {
        const tags = (op as { tags?: unknown }).tags;
        if (Array.isArray(tags)) for (const tag of tags) used.add(String(tag));
      }
    }

    requireFloor("tags used on operations", [...used], 38);
    expect([...used].filter((tag) => !declared.has(tag)).sort()).toEqual([]);
    expect(
      [...declared].filter((tag) => !used.has(tag)).sort(),
      "a declared tag no operation carries",
    ).toEqual([]);
  });
});
