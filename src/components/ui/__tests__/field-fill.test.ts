/**
 * One fill for every field. A select or date field in the page colour beside a
 * transparent input read as two kinds of field on the same card, in the light
 * theme only. Every shared field takes the same pair, and no call site paints
 * one of its own.
 */
import { describe, expect, it } from "vitest";

import { readSource, readSourceFolder } from "@/__tests__/helpers/source-files";

const FIELDS = [
  "input",
  "textarea",
  "native-select",
  "select",
  "date-field",
  "time-field",
];

describe("field fill", () => {
  it.each(FIELDS)("%s is transparent, tinted on the dark theme", (name) => {
    const source = readSource(`src/components/ui/${name}.tsx`, "border-input");
    const box = source
      .split("\n")
      .filter((line) => /border-input(?!-)/.test(line) && line.includes('"'));
    expect(box).toHaveLength(1);
    expect(box[0]).toMatch(/(?<![:\w-])bg-transparent(?![\w-])/);
    expect(box[0]).toContain("dark:bg-input/30");
    expect(box[0]).not.toContain("bg-background");
  });

  it("no call site gives a field a fill of its own", () => {
    const tag =
      /<(?:Input|Textarea|NativeSelect|SelectTrigger|DateField|TimeField)\b[^<]*?className="([^"]*)"/g;
    let seen = 0;
    const own: string[] = [];
    for (const [file, text] of readSourceFolder("src", {
      floor: 800,
      extensions: [".tsx"],
      include: (rel) => !rel.includes("__tests__"),
    })) {
      for (const match of text.matchAll(tag)) {
        seen += 1;
        if (/(?<![:\w-])bg-(?!\[)/.test(match[1])) {
          own.push(`${file}: ${match[1]}`);
        }
      }
    }
    expect(seen).toBeGreaterThan(50);
    expect(own).toEqual([]);
  });
});
