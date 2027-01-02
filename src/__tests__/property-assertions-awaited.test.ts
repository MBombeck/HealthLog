/**
 * A property run is always asynchronous, also when its predicate is not. A
 * call nobody awaits lets its test pass before a case has failed, so every
 * call is awaited and nothing runs a property past the shared helper.
 */
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { assertProperty } from "../../tests/property/fast-check";
import { readSourceFolder } from "./helpers/source-files";

const HELPER = "tests/property/fast-check.ts";
const SELF = "src/__tests__/property-assertions-awaited.test.ts";

const files = [
  ...readSourceFolder("src", { floor: 5000 }).map(
    ([rel, source]) => [`src/${rel}`, source] as const,
  ),
  ...readSourceFolder("tests", { floor: 300 }).map(
    ([rel, source]) => [`tests/${rel}`, source] as const,
  ),
].filter(
  ([file, source]) =>
    source.includes("fast-check") && file !== HELPER && file !== SELF,
);

describe("property assertions", () => {
  it("are awaited at every call and go through the shared helper", () => {
    let calls = 0;
    const offenders: string[] = [];
    for (const [file, source] of files) {
      for (const call of source.matchAll(/(\bawait\s+)?\bassertProperty\(/g)) {
        calls += 1;
        if (!call[1]) offenders.push(`${file}: assertProperty without await`);
      }
      if (/\bfc\s*\.\s*(assert|sample|statistics)\(/.test(source)) {
        offenders.push(`${file}: runs fast-check past the shared helper`);
      }
    }
    expect(offenders).toEqual([]);
    expect(calls).toBeGreaterThan(50);
  });

  it("fail for a synchronous predicate that does not hold", async () => {
    let cases = 0;
    await expect(
      assertProperty(
        fc.property(fc.integer(), (value) => {
          cases += 1;
          expect(value).not.toBe(value);
        }),
      ),
    ).rejects.toThrow(/Property failed/);
    expect(cases).toBeGreaterThan(0);
  });

  it("run every case they were asked for", async () => {
    let cases = 0;
    await assertProperty(
      fc.property(fc.integer(), () => {
        cases += 1;
      }),
      40,
    );
    expect(cases).toBeGreaterThanOrEqual(40);
  });
});
