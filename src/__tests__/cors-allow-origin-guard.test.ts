/**
 * HealthLog answers no CORS, with exactly one exception (#1437).
 *
 * An `Access-Control-Allow-Origin` header on any route that reads the session
 * cookie would let every page on the web read that route with the visitor's
 * credentials. Same-origin only is therefore structural: no file sets the
 * header. The one exception is the SMART Health Card key set at
 * `/.well-known/jwks.json`, which the specification requires to be readable
 * cross-origin and which is public by definition (public keys, no cookie, no
 * per-person data).
 *
 * This guard reads every source file under `src/` (`.well-known` included)
 * plus `next.config.ts`, comments stripped, and fails on any file other than
 * that one route that names the header, or that turns on CORS through a
 * `headers()` rule in the Next config.
 */
import { describe, expect, it } from "vitest";
import { join } from "node:path";

import {
  readSource,
  scanSourceMatches,
  stripComments,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

/** The only file allowed to send the header, and the value it sends. */
const ALLOWED: Record<string, string> = {
  "app/.well-known/jwks.json/route.ts": "*",
};

const HEADER = /access-control-allow-origin/gi;

/** Every file under `src/` (tests and the generated client aside) naming it in code. */
function filesNamingTheHeader(): string[] {
  const hits = scanSourceMatches(SRC, HEADER, {
    fileFloor: 2000,
    // The key set itself names it, so a sweep that finds nothing is broken.
    matchFloor: 1,
    stripComments: true,
    include: (rel) =>
      !rel.startsWith("generated/") &&
      !/(^|\/)__tests__\//.test(rel) &&
      !/\.test\.tsx?$/.test(rel),
  });
  return [...new Set(hits.map((h) => h.file))].sort();
}

describe("CORS: one public route, nothing else", () => {
  it("only the health card key set sets Access-Control-Allow-Origin", () => {
    expect(filesNamingTheHeader()).toEqual(Object.keys(ALLOWED));
  });

  it("the key set sends the wildcard and reads no credential", () => {
    for (const [rel, value] of Object.entries(ALLOWED)) {
      const code = stripComments(
        readSource(join("src", rel), "publishedJwks"),
        rel,
      );
      expect(code).toMatch(
        new RegExp(`"Access-Control-Allow-Origin":\\s*"\\${value}"`),
      );
      // Never credentials, never a cookie or session read.
      expect(code).not.toMatch(/Allow-Credentials/i);
      expect(code).not.toMatch(
        /cookies\(|getSession|requireAuth|requireSelfAuth/,
      );
    }
  });

  it("next.config.ts adds no CORS header", () => {
    const config = stripComments(
      readSource("next.config.ts", "headers"),
      "next.config.ts",
    );
    expect(config).not.toMatch(/access-control-allow-origin/i);
  });

  it("the matcher notices a stray header in code and ignores a comment", () => {
    const stray = stripComments(
      `return new Response("", { headers: { "access-control-allow-origin": "https://x.example" } });`,
      "stray.ts",
    );
    expect(stray).toMatch(/access-control-allow-origin/i);
    expect(
      stripComments("// no Access-Control-Allow-Origin here", "c.ts"),
    ).not.toMatch(/access-control-allow-origin/i);
  });
});
