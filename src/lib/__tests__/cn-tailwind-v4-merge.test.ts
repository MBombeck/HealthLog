import { describe, expect, it } from "vitest";

import { cn } from "@/lib/utils";

describe("cn merges by Tailwind CSS v4 rules", () => {
  it("keeps a leading-* class before a theme font size", () => {
    expect(cn("leading-tight font-semibold", "text-lg")).toBe(
      "leading-tight font-semibold text-lg",
    );
  });

  it("lets a font size with a line-height modifier replace leading-*", () => {
    expect(cn("leading-tight", "text-lg/7")).toBe("text-lg/7");
  });

  it("still resolves conflicts within a group", () => {
    expect(cn("text-sm", "text-lg")).toBe("text-lg");
    expect(cn("leading-none", "leading-tight")).toBe("leading-tight");
  });
});
