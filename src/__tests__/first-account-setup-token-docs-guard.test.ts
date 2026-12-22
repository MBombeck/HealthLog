/**
 * Every install guide that says the first account becomes the admin also says
 * that a fresh instance asks for the setup token first.
 *
 * Since 1.50 the first account needs the setup token the server prints to its
 * log (`src/lib/auth/setup-token.ts`). The install steps are written in several
 * places, and all but one kept promising that whoever registers first becomes
 * the admin, so an operator following them met a token prompt no guide named.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

function markdownUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return markdownUnder(path);
    return name.endsWith(".md") ? [path] : [];
  });
}

const FILES = [
  join(ROOT, "README.md"),
  join(ROOT, "docker-compose.yml"),
  ...markdownUnder(join(ROOT, "docs/self-hosting")),
];

const PROMISE =
  /first (?:registered )?(?:account|user)[^.]*?becomes (?:the )?admin/gi;
const SETUP_TOKEN = /setup token|SETUP_TOKEN/;
/** How far around a promise the setup token has to be named. */
const REACH = 300;

/** The file as prose: comment markers and line breaks folded away. */
function prose(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/^[ \t]*#[ \t]?/gm, "")
    .replace(/\s+/g, " ");
}

/** Each promise in a file with the text around it. */
const promises = FILES.flatMap((file) =>
  [...prose(file).matchAll(PROMISE)].map(
    (m) =>
      [
        relative(ROOT, file),
        prose(file).slice(
          Math.max(0, m.index - REACH),
          m.index + m[0].length + REACH,
        ),
      ] as const,
  ),
);

describe("first-account instructions", () => {
  it("finds the install steps that name the first admin", () => {
    expect(promises.length).toBeGreaterThanOrEqual(7);
  });

  it.each(promises)("%s names the setup token beside it", (_file, around) => {
    expect(around).toMatch(SETUP_TOKEN);
  });
});
