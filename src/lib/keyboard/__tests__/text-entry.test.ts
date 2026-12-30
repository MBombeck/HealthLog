/**
 * Enter in a text field goes through `isEnterKey`. A field that compares the
 * key itself sends or saves half a word for everyone who writes Korean,
 * Chinese or Japanese; eight fields did.
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder } from "../../../__tests__/helpers/source-files";
import { isEnterKey } from "../text-entry";

const BARE_ENTER = /\bkey\s*[!=]==\s*["']Enter["']/;
const TEXT_FIELD =
  /<(?:Input|Textarea|input|textarea)\b|HTML(?:Input|TextArea)Element/;

const offends = (source: string) =>
  BARE_ENTER.test(source) && TEXT_FIELD.test(source);

describe("Enter in a text field", () => {
  it("is not the press that accepts a composed word", () => {
    const press = (key: string, isComposing: boolean, keyCode: number) =>
      isEnterKey({ key, keyCode, nativeEvent: { isComposing } });
    expect(press("Enter", false, 13)).toBe(true);
    expect(press("Enter", true, 229)).toBe(false);
    expect(press("Enter", false, 229)).toBe(false);
    expect(press("a", false, 65)).toBe(false);
  });

  it("is read through the shared helper in every component with a field", () => {
    const files = readSourceFolder("src/components", {
      floor: 800,
      extensions: [".tsx"],
      include: (rel) => !rel.includes("__tests__"),
    });
    const using = files.filter(([, source]) => source.includes("isEnterKey("));
    expect(using.length).toBeGreaterThanOrEqual(13);
    // The matcher still fires on a real field with the helper taken out.
    for (const [rel, source] of using) {
      const bare = source.replace(/!?isEnterKey\(\w+\)/, 'e.key === "Enter"');
      expect(offends(bare), rel).toBe(true);
    }
    expect(
      files.filter(([, source]) => offends(source)).map(([rel]) => rel),
      "use isEnterKey from @/lib/keyboard/text-entry",
    ).toEqual([]);
  });
});
