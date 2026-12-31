/**
 * A write that sets an account's timezone goes through `writeUserTimezone`,
 * which notes the zone on a running blood pressure week in the same
 * transaction. A new way to set the zone that only ran the shared refresh
 * would leave that week on the old clock, so every caller that reports a
 * written zone to `afterIdentityFieldsChanged` has to write it there too.
 *
 * Not matched: a write to the column that runs no refresh at all.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  requireFloor,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(__dirname, "..");
const REPORTS_A_ZONE =
  /\bidentityChange\s*\(|\bafterIdentityFieldsChanged\s*\(\s*[^{]*\{[^}]*\btimezone\s*:(?!\s*false\b)/;

describe("setting an account's timezone", () => {
  it("notes the zone with the write, at every caller of the refresh", () => {
    const callers = walkSourceFiles(SRC, { floor: 2000 })
      .filter((rel) => !rel.includes("__tests__"))
      .map((rel) => ({
        rel,
        source: stripComments(readSourceText(join(SRC, rel)), rel),
      }))
      .filter(
        ({ rel, source }) =>
          rel !== "lib/auth/identity-change.ts" && REPORTS_A_ZONE.test(source),
      );
    requireFloor("callers that report a zone", callers, 5);
    expect(
      callers
        .filter(({ source }) => !/\bwriteUserTimezone\s*\(/.test(source))
        .map(({ rel }) => rel),
    ).toEqual([]);
  });
});
