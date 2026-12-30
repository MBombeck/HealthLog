import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { scanSourceMatches } from "@/__tests__/helpers/source-files";

import { describeError } from "../describe-error";

describe("describeError", () => {
  it("drops a Prisma call's arguments and keeps what helps", () => {
    const error = new Error(
      "\nInvalid `prisma.measurement.create()` invocation:\n\n{\n  data: { value: 181.4 }\n}\n\nArgument `type` is missing.",
    );
    error.name = "PrismaClientValidationError";
    const text = describeError(error);
    expect(text).not.toContain("181.4");
    expect(text).toContain("PrismaClientValidationError");
    expect(text).toContain("Argument `type` is missing.");
    expect(text).toMatch(/\n\s+at /);
  });

  it("names the cause and the parts of an aggregate", () => {
    const refused = Object.assign(new Error("connect failed"), {
      code: "ECONNREFUSED",
    });
    const text = describeError(
      new Error("outer", { cause: new AggregateError([refused], "") }),
    );
    expect(text).toContain("caused by Error [ECONNREFUSED]: connect failed");
  });
});

describe("console lines in server code", () => {
  it("never print an error object as it is", () => {
    const include = (rel: string) =>
      !/^generated\/|__tests__\/|^components\/|^hooks\/|^lib\/pwa\//.test(
        rel,
      ) && !/\.test\.tsx?$/.test(rel);
    const root = join(process.cwd(), "src");
    const described = scanSourceMatches(root, /\bdescribeError\(\w+\)/g, {
      fileFloor: 2000,
      matchFloor: 20,
      stripComments: true,
      include,
    });
    expect(described.length).toBeGreaterThan(0);
    const offenders = scanSourceMatches(
      root,
      // The first alternative keeps the sweep's own floor honest.
      /\bdescribeError\(error\)|console\.(?:error|warn)\([^;]*?,\s*(?:e|reason|\w*[Ee]rr(?:or)?)\s*,?\s*\)/g,
      { fileFloor: 2000, matchFloor: 1, stripComments: true, include },
    ).filter((hit) => !hit.text.startsWith("describeError"));
    expect(offenders.map((hit) => hit.file)).toEqual([]);
  });
});
