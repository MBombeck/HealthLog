/**
 * A button's height comes from its `size`, not from a class at the call site
 * (UI standards §12).
 *
 * On a desktop there are two control heights, 36 px (`h-control`, the
 * standard tier) and 32 px (`h-control-compact`, a list row or a card
 * header), both switched under `desk:` in the primitives. Hundreds of call
 * sites still spell a height by hand (`min-h-11 sm:min-h-9`, `size-10`,
 * `h-8`, …), which is how one `Button` size ended up at four heights. Those
 * are swept in a later step; until then this is a ratchet, not a ban: the
 * number of `<Button>` and `<ConfirmButton>` openings whose `className`
 * carries a height class may only go down. A new one fails the run; a site
 * that drops its class lowers the number, and the baseline must follow so
 * the room it freed cannot be spent again.
 *
 * Matched: an opening tag of `Button` or `ConfirmButton` in a `.tsx` file
 * under `src/` (tests excluded), whose `className` (a string, a template, or
 * a `cn(…)` expression, all read as text) holds `h-*`, `min-h-*`, `size-*`
 * or `py-*`, with or without variants (`sm:min-h-9`, `desk:size-control`).
 *
 * Not matched (stated, not hidden): a class passed through a prop of a
 * wrapper component (`<DeleteButton className=…>`), a class built at
 * runtime from a variable.
 */
import { describe, expect, it } from "vitest";
import { join } from "node:path";

import baseline from "./button-height-baseline.json";
import { readSourceText, walkSourceFiles } from "./helpers/source-files";

const SRC = join(__dirname, "..");
const TAGS = ["Button", "ConfirmButton"] as const;
const HEIGHT_CLASS =
  /(?:^|[\s"'`{(,])(?:[a-z0-9-]+(?:\[[^\]]*\])?:)*(?:min-h|h|size|py)-(?:\[[^\]]+\]|[0-9.]+|control(?:-compact)?|px|full|auto|fit|screen)(?=[\s"'`)},]|$)/;

/** The opening tag starting at `start`, read to its closing `>`. */
function openingTag(source: string, start: number): string {
  let depth = 0;
  for (let i = start; i < source.length && i < start + 6000; i++) {
    const c = source[i];
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0 && source[i - 1] !== "=") {
      return source.slice(start, i + 1);
    }
  }
  return source.slice(start, start + 6000);
}

/**
 * Where the tag's own `className` starts: outside every `{…}`, so an icon
 * passed as `icon={<Trash2 className="size-4" />}` is not read as the button's.
 */
function ownClassNameAt(tag: string): number {
  let depth = 0;
  for (let i = 0; i < tag.length; i++) {
    if (tag[i] === "{") depth++;
    else if (tag[i] === "}") depth--;
    else if (depth === 0 && /^\sclassName=/.test(tag.slice(i, i + 11)))
      return i;
  }
  return -1;
}

/** The `className` value of an opening tag, or "" without one. */
function classNameOf(tag: string): string {
  const at = ownClassNameAt(tag);
  if (at < 0) return "";
  const rest = tag.slice(at + " className=".length);
  if (rest.startsWith('"')) return rest.slice(1, rest.indexOf('"', 1));
  if (!rest.startsWith("{")) return "";
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "{") depth++;
    else if (rest[i] === "}" && --depth === 0) return rest.slice(1, i);
  }
  return rest;
}

/** Every Button / ConfirmButton opening with a height class, as `file:line`. */
function findHeightOverrides(
  files: { path: string; source: string }[],
): string[] {
  const hits: string[] = [];
  for (const { path, source } of files) {
    for (const tag of TAGS) {
      const re = new RegExp(`<${tag}(?=[\\s>/])`, "g");
      let m: RegExpExecArray | null;
      while ((m = re.exec(source))) {
        if (HEIGHT_CLASS.test(classNameOf(openingTag(source, m.index)))) {
          const line = source.slice(0, m.index).split("\n").length;
          hits.push(`${path}:${line}`);
        }
      }
    }
  }
  return hits;
}

describe("no new hand-set button heights (ratchet)", () => {
  const files = walkSourceFiles(SRC, { floor: 2500 })
    .filter(
      (p) =>
        p.endsWith(".tsx") &&
        !p.includes("__tests__/") &&
        !p.endsWith(".test.tsx") &&
        !p.startsWith("generated/"),
    )
    .map((path) => ({ path, source: readSourceText(join(SRC, path)) }));

  it("the matcher sees the spellings it claims to", () => {
    const probe = (className: string) =>
      findHeightOverrides([
        { path: "probe.tsx", source: `<Button ${className}>x</Button>` },
      ]).length;
    expect(probe('className="min-h-11 sm:min-h-9"')).toBe(1);
    expect(probe('className={cn("gap-2", open && "size-10")}')).toBe(1);
    expect(probe("className={`px-0 ${x} desk:h-control-compact`}")).toBe(1);
    expect(probe('className="py-1.5"')).toBe(1);
    expect(probe('size="sm" className="gap-2 text-xs"')).toBe(0);
    expect(probe('className="shrink-0" onClick={() => a > b}')).toBe(0);
  });

  it("the count of hand-set heights does not grow", () => {
    const hits = findHeightOverrides(files);
    // A sweep that finds nothing is a broken matcher, not a clean tree.
    expect(hits.length).toBeGreaterThan(100);
    expect(
      hits.length,
      `${hits.length} Button / ConfirmButton call sites set a height by hand, ` +
        `the baseline allows ${baseline.count}. Use the button's size instead ` +
        `(UI standards §12).`,
    ).toBeLessThanOrEqual(baseline.count);
    expect(
      hits.length,
      `the hand-set heights went down to ${hits.length}: lower "count" in ` +
        `src/__tests__/button-height-baseline.json to ${hits.length}.`,
    ).toBe(baseline.count);
  });
});
