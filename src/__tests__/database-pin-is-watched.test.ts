import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * The bundled database is pinned to an exact minor, AND something watches it.
 *
 * Both halves matter and only together. The pin exists so a database change is
 * a deliberate, reviewable one rather than whatever the registry happens to
 * serve on the day an operator pulls. But PostgreSQL ships security and
 * data-corruption fixes in minor releases and recommends running the current
 * one, so a pin nobody moves ships a knowingly outdated database: this line
 * sat on 16.14 for five weeks after 16.15 was published, because the
 * `docker` ecosystem Dependabot was configured with reads the Dockerfile and
 * never looks at a compose file.
 *
 * So: drop the pin and the deliberate-update model goes; drop the watch and
 * the pin ages in silence. This test fails on either.
 *
 * A configured watch can still be blind. Dependabot files images by name, so
 * two majors under the one name `postgres` are one dependency: its version is
 * the older one, every update of the newer one counts as an ignored major, and
 * the run ends with "All updates for postgres were ignored" and a green tick.
 * That hid 18.7 for seven weeks. The older major is therefore written with its
 * full path, which gives it a name of its own.
 */

const ROOT = resolve(__dirname, "../..");

function read(relative: string): string {
  return readFileSync(resolve(ROOT, relative), "utf8");
}

describe("the bundled database pin", () => {
  it("names an exact minor version, not a floating major alias", () => {
    const images = [
      ...read("docker-compose.yml").matchAll(
        /^\s*image:\s*(?:docker\.io\/library\/)?(postgres:\S+)/gm,
      ),
    ].map((match) => match[1]);

    // The database itself and `db-upgrade`, which reads the Postgres 16 data
    // of an install from v1.45 or earlier.
    expect(images.length).toBe(2);
    for (const image of images) {
      // `postgres:18-alpine` or `postgres:18` would match a moving target.
      expect(image).toMatch(/^postgres:\d+\.\d+-alpine$/);
    }
  });

  it("lets a major version through only as a decision, never as an update PR", () => {
    const dependabot = read(".github/dependabot.yml");
    // The first run of the compose ecosystem proposed 16.15 -> 18.6. A
    // PostgreSQL major changes the on-disk format, so it is a migration the
    // project schedules, not an update an operator merges on a Tuesday.
    expect(dependabot).toMatch(
      /dependency-name:\s*"postgres"[\s\S]{0,200}version-update:semver-major/,
    );
  });

  it("gives every major a name of its own, with its majors held back", () => {
    const dependabot = read(".github/dependabot.yml");
    for (const [file, ecosystem, line] of [
      ["docker-compose.yml", "docker-compose", /^\s*image:\s*(\S+)/gm],
      ["Dockerfile", "docker", /^FROM (\S+) AS /gm],
    ] as const) {
      const block = dependabot
        .split(/^ {2}- package-ecosystem: /m)
        .find((entry) => entry.startsWith(`"${ecosystem}"`));
      const majors = new Map<string, Set<string>>();
      for (const [, image] of read(file).matchAll(line)) {
        // The name Dependabot derives: without the registry and the tag.
        const match = /^(?:docker\.io\/)?((?:library\/)?postgres):(\d+)/.exec(
          image,
        );
        if (!match) continue;
        const [, name, major] = match;
        majors.set(name, (majors.get(name) ?? new Set()).add(major));
      }

      expect(majors.size, `${file} names two Postgres majors`).toBe(2);
      for (const [name, versions] of majors) {
        expect([...versions], `${file}: ${name}`).toHaveLength(1);
        expect(block, `${ecosystem} holds back majors of ${name}`).toMatch(
          new RegExp(
            `dependency-name: "${name}"\\n\\s+update-types: \\["version-update:semver-major"\\]`,
          ),
        );
      }
    }
  });

  it("is watched by the compose ecosystem, which is not the Dockerfile one", () => {
    const dependabot = read(".github/dependabot.yml");
    const ecosystems = [
      ...dependabot.matchAll(/package-ecosystem:\s*"([^"]+)"/g),
    ].map((match) => match[1]);

    expect(ecosystems).toContain("docker-compose");
    // The Dockerfile watch is a separate entry and does not stand in for it.
    expect(ecosystems).toContain("docker");
  });
});
