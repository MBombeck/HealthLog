/**
 * What the guides say about the first start, against the code.
 *
 * The server setup was rebuilt in 1.50 and the main guide went on describing
 * the five steps of 1.49 and a registration that stays open; eight places kept
 * a login that "silently fails" long after the server refuses it with a
 * reason. A person who has just installed HealthLog has nothing else to go by.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { SERVER_SETUP_SEGMENTS } from "@/lib/admin/server-setup";
import en from "../../messages/en.json";

import { readSourceText } from "./helpers/source-files";

const ROOT = process.cwd();
const read = (path: string) => readSourceText(join(ROOT, path));

const GUIDES = [
  "README.md",
  "docker-compose.yml",
  ".env.example",
  ".env.production.example",
  ...readdirSync(join(ROOT, "docs/self-hosting"), { recursive: true })
    .map(String)
    .filter((file) => /\.(?:md|json|xml)$/.test(file))
    .map((file) => join("docs/self-hosting", file)),
];

describe("the guides on a first start", () => {
  it("list the server setup's steps in their order", () => {
    const guide = read("docs/self-hosting/getting-started.md");
    const section = guide.slice(
      guide.indexOf("**The server setup**"),
      guide.indexOf("**Your own setup**"),
    );
    const listed = [...section.matchAll(/^\d+\. \*\*([^*]+)\.\*\*/gm)].map(
      (match) => match[1],
    );
    const labels = en.setup.server.segments as Record<string, string>;
    expect(listed).toEqual(SERVER_SETUP_SEGMENTS.map((id) => labels[id]));
  });

  it("carry none of the sentences the code has outgrown", () => {
    expect(GUIDES.length).toBeGreaterThan(20);
    const outgrown =
      /silently fail|fail silently|no OIDC flow for the native iOS|stays \*\*open\*\* after the first admin/i;
    expect(
      GUIDES.filter((file) =>
        outgrown.test(read(file).replace(/\n\s*#?\s*/g, " ")),
      ),
    ).toEqual([]);
  });
});
