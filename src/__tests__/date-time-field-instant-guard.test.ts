/**
 * One place turns an instant into a date-time field's text and back:
 * `src/lib/tz/instant-field.ts`. Ten edit forms each had their own cut to the
 * minute and re-parsed it on save, which moved every row they saved.
 *
 * Two rules over the source:
 *  - nothing else builds that text, neither by shifting an instant by the
 *    browser's offset nor from the local hours;
 *  - a file that seeds a field from a stored instant (`instantFieldValue`)
 *    reads it back through `instantFromField` with the stored instant. The
 *    field itself may sit in another file, as on the measurement edit.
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
/** Seeds a new entry from the current time; there is no stored instant. */
const NEW_ENTRY_SEED = "components/day/prefill.ts";
const BUILDS_FIELD_TEXT =
  /\bgetTimezoneOffset\b|\b(?:pad\w*|String)\(\s*[\w.]+\.getHours\(\)/;

const files = walkSourceFiles(SRC, { floor: 3000 }).filter(
  (file) => !/__tests__|\.test\.|^generated\//.test(file),
);
const code = (file: string) => stripComments(readSourceText(join(SRC, file)));

describe("a stored instant in a date-time field", () => {
  it("becomes the field's text in one place", () => {
    expect(files.filter((f) => BUILDS_FIELD_TEXT.test(code(f)))).toEqual([
      HOME,
    ]);
    // The copy the entry forms used to carry.
    expect("pad(\n  d.getHours(),\n)").toMatch(BUILDS_FIELD_TEXT);
  });

  it("is read back against the stored instant by every form that opens one", () => {
    const seeded = files.filter(
      (f) =>
        f !== HOME &&
        f !== NEW_ENTRY_SEED &&
        /\binstantFieldValue\(/.test(code(f)),
    );
    expect(seeded.length).toBeGreaterThanOrEqual(10);
    const offenders = seeded.filter(
      (f) =>
        !/\binstantFromField\(\s*[^,()]+,\s*[^)\s]/.test(code(f)) ||
        /new Date\(\s*[\w.]+\s*\)\.toISOString\(/.test(code(f)),
    );
    expect(offenders).toEqual([]);
  });
});
