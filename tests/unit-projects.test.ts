import { describe, expect, it } from "vitest";

import { needsIsolation } from "./unit-projects";

/**
 * A file the classifier misses shares its worker with others and leaves its
 * changes behind, which only a shuffled run notices.
 */
describe("needsIsolation", () => {
  it.each([
    ["an assigned variable", 'process.env.ENCRYPTION_KEY = "x";'],
    ["a defaulted variable", 'process.env.ENCRYPTION_KEY ??= "x";'],
    ["a global", "globalThis.window = fake;"],
    ["a cast global", "(globalThis as { window?: unknown }).window = fake;"],
    ["an aliased global", "const g = globalThis as Record<string, unknown>;"],
    ["a module's test hook", "resetUrlStateForTests();"],
  ])("isolates a file with %s", (_name, source) => {
    expect(needsIsolation(source)).toBe(true);
  });

  it.each([
    ["reads a variable", "const path = process.env.PATH ?? fallback;"],
    ["compares one", 'if (process.env.TZ === "UTC") run();'],
    ["says so in prose", "// keeps the window as it was"],
    ["reads a global", "expect(globalThis.window).toBeUndefined();"],
  ])("shares a file that only %s", (_name, source) => {
    expect(needsIsolation(source)).toBe(false);
  });
});
