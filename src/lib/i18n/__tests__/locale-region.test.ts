/**
 * One region reader for a locale tag, and nothing reads a region elsewhere.
 *
 * The crisis-resource resolver once split the tag on "-" and took the first
 * two-letter part after the language, so a private-use or extension subtag
 * ("en-x-de", "en-u-kr-latn") chose a country and with it the wrong crisis
 * line. The week-start resolver beside it already asked the platform. Both
 * now go through `localeRegion`; the scan below refuses a second
 * `Intl.Locale(...).region` read outside it.
 *
 * Its limit: a future hand-rolled split is not recognisable by shape (the
 * tree splits date strings on "-" in dozens of places). The behaviour cases
 * here and in `crisis-resources.test.ts` are what catch that one.
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  readSourceText,
  requireFloor,
  stripComments,
  walkSourceFiles,
} from "@/__tests__/helpers/source-files";

import { localeRegion } from "../locale-region";

describe("localeRegion", () => {
  it("reads the region position only", () => {
    expect(localeRegion("en-BE")).toBe("BE");
    expect(localeRegion("zh-hant-tw")).toBe("TW");
    expect(localeRegion("en-BE-u-ca-gregory")).toBe("BE");
    expect(localeRegion("en")).toBeUndefined();
    expect(localeRegion("en-x-de")).toBeUndefined();
    expect(localeRegion("en-u-kr-latn")).toBeUndefined();
    expect(localeRegion("not a tag")).toBeUndefined();
  });
});

describe("region reads", () => {
  const READ = /Intl\.Locale\s*\([^)]*\)\s*\.region\b/g;

  it("live in locale-region.ts alone", () => {
    const root = join(process.cwd(), "src");
    const hits: string[] = [];
    for (const rel of walkSourceFiles(root, { floor: 1000 })) {
      if (rel.includes("__tests__/") || rel.startsWith("generated/")) continue;
      const code = stripComments(readSourceText(join(root, rel)));
      for (const _ of code.matchAll(READ)) hits.push(rel);
    }
    requireFloor("Intl.Locale region reads", hits, 1);
    expect(hits).toEqual(["lib/i18n/locale-region.ts"]);
  });
});
