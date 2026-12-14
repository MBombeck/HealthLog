/**
 * Every numeric field in settings, goals and targets names its `step`.
 *
 * A `type="number"` input without one gets a step of 1, and without a `min`
 * the browser anchors that grid at whatever value the field was seeded with.
 * The managed-record goals form had neither: a seeded 36.26 kg refused 36.2
 * and every other value not 1 kg away from the seed, in the browser's words
 * and before any request was sent. A step is a statement about the unit's
 * precision, so the field has to make it; goal fields make it through
 * `GoalValueInput`, which takes the step from the metric.
 */
import { describe, expect, it } from "vitest";

import { readSource, readSourceFolder } from "./helpers/source-files";

/** Folder → floor on the source files the walk must find there. */
const DIRS: Array<[string, number]> = [
  ["src/components/settings", 200],
  ["src/components/targets", 4],
  ["src/components/profile", 1],
];

const isComponentSource = (rel: string) =>
  rel.endsWith(".tsx") &&
  !rel.includes("__tests__/") &&
  !rel.includes(".test.");

/**
 * The JSX opening tag around each `type="number"`: from the nearest `<Tag`
 * before it to the first `/>` or `>` after it that closes the tag. Props
 * hold arrow functions, so a bare `>` inside braces does not end the tag.
 */
function numberInputTags(source: string): string[] {
  const tags: string[] = [];
  const marker = /type="number"/g;
  for (const match of source.matchAll(marker)) {
    const at = match.index;
    const start = source.lastIndexOf("<", at);
    let depth = 0;
    let end = at;
    for (; end < source.length; end += 1) {
      const ch = source[end];
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
      else if (ch === ">" && depth === 0) break;
    }
    tags.push(source.slice(start, end + 1));
  }
  return tags;
}

const fields = DIRS.flatMap(([dir, floor]) =>
  readSourceFolder(dir, { floor, include: isComponentSource }).flatMap(
    ([rel, source]) =>
      numberInputTags(source).map((tag) => ({ file: `${dir}/${rel}`, tag })),
  ),
);

describe("settings number inputs name their step", () => {
  it("finds the fields it is meant to check", () => {
    // An empty match set would pass the check below for nothing.
    expect(fields.length).toBeGreaterThanOrEqual(10);
    expect(fields.some((f) => f.file.endsWith("goal-value-input.tsx"))).toBe(
      true,
    );
  });

  it("every type=number input passes a step", () => {
    const missing = fields
      .filter(({ tag }) => !/\sstep\s*=/.test(tag))
      .map(({ file, tag }) => `${file}: ${tag.split("\n")[0]}`);
    expect(missing).toEqual([]);
  });

  it("goal fields go through GoalValueInput, not a bare number input", () => {
    const goalForms = [
      "src/components/settings/thresholds-editor-section.tsx",
      "src/components/settings/managed-record/thresholds-form.tsx",
      "src/components/targets/target-edit-sheet.tsx",
    ];
    for (const file of goalForms) {
      const source = readSource(file, "<GoalValueInput");
      expect(numberInputTags(source), file).toEqual([]);
      expect(source, file).toContain("<GoalValueInput");
    }
  });
});
