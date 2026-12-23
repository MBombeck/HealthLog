/**
 * One place turns an instant into a date-time field's text and back:
 * `src/lib/tz/instant-field.ts`. Ten edit forms each had their own cut to the
 * minute and re-parsed it on save, which moved every row they saved.
 *
 * Two rules over the components:
 *  - none shifts an instant by the browser's offset itself;
 *  - one that seeds a field from a stored instant (`instantFieldValue`) reads
 *    the field back through `instantFromField` with the stored instant.
 *
 * What an edit sends is asserted per form in
 * `src/components/__tests__/edit-keeps-its-instant.browser.test.tsx`.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");
const HOME = "lib/tz/instant-field.ts";

const files = walkSourceFiles(SRC, { floor: 3000 }).filter(
  (file) => !/__tests__|\.test\.|^generated\//.test(file),
);
const code = (file: string) => stripComments(readSourceText(join(SRC, file)));

describe("a stored instant in a date-time field", () => {
  it("is shifted by the browser's offset in one place", () => {
    expect(files.filter((f) => /\bgetTimezoneOffset\b/.test(code(f)))).toEqual([
      HOME,
    ]);
  });

  it("is read back against the stored instant by every form that opens one", () => {
    const seeded = files.filter(
      (f) =>
        /<DateTimeField\b/.test(code(f)) &&
        /\binstantFieldValue\(/.test(code(f)),
    );
    expect(seeded.length).toBeGreaterThanOrEqual(8);
    const offenders = seeded.filter(
      (f) =>
        !/\binstantFromField\(\s*[^,()]+,\s*[^)\s]/.test(code(f)) ||
        /new Date\(\s*[\w.]+\s*\)\.toISOString\(/.test(code(f)),
    );
    expect(offenders).toEqual([]);
  });
});
