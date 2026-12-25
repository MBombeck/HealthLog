import { readFileSync } from "node:fs";
import { join } from "node:path";

import { verify } from "@node-rs/argon2";
import { describe, expect, it } from "vitest";

/**
 * The README publishes the demo's sign-in, and `scripts/seed-demo.ts` writes
 * its Argon2id hash. When the two part, a visitor cannot sign in and nothing
 * else notices (#805).
 */
const read = (path: string) =>
  readFileSync(join(__dirname, "..", "..", path), "utf8");

describe("published demo password", () => {
  it("opens the account the seed script writes", async () => {
    const published = /Sign in with `demo` \/ `([^`]+)`/.exec(
      read("README.md"),
    )?.[1];
    const hashes = new Set(
      read("scripts/seed-demo.ts").match(/\$argon2id\$[^"'\s]+/g) ?? [],
    );
    expect(published).toBeTruthy();
    expect(hashes.size).toBe(1);
    expect(await verify([...hashes][0]!, published!)).toBe(true);
  });
});
