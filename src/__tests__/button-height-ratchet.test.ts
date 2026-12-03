/**
 * A button's height comes from its `size`, not from a class at the call site
 * (UI standards §12).
 *
 * On a desktop there are two control heights, 36 px (`h-control`, the
 * standard tier) and 32 px (`h-control-compact`, a list row or a card
 * header), both switched under `desk:` in the primitives. Hundreds of call
 * sites still spell a height by hand (`min-h-11 sm:min-h-9`, `size-10`,
 * `h-8`, …), which is how one `Button` size ended up at four heights. Those
 * were swept in two steps. What is left are the deliberate ones (a text-like
 * button with `h-auto`, the floating action, a large tile, a compact-tier
 * marker under `desk:`), and for those this is a ratchet: the number of
 * `<Button>` and `<ConfirmButton>` openings whose `className` carries a
 * height class may only go down. A new one fails the run; a site that drops
 * its class lowers the number, and the baseline must follow so the room it
 * freed cannot be spent again.
 *
 * One spelling is banned outright: a height switched on width (`sm:min-h-9`,
 * `sm:size-9`, `max-sm:size-11`, …). A control's height follows the pointer,
 * through the primitive or under `desk:`, so a touch tablet keeps its 44 px.
 *
 * Matched: an opening tag of `Button` or `ConfirmButton` in a `.tsx` file
 * under `src/` (tests excluded), whose `className` (a string, a template, or
 * a `cn(…)` expression, all read as text) holds `h-*`, `min-h-*`, `size-*`
 * or `py-*`, with or without variants (`sm:min-h-9`, `desk:size-control`).
 *
 * Not matched (stated, not hidden): a class passed through a prop of a
 * wrapper component (`<DeleteButton className=…>`), a class built at
 * runtime from a variable, a height on a raw `<button>`.
 */
import { describe, expect, it } from "vitest";
import { join } from "node:path";

import baseline from "./button-height-baseline.json";
import { readSourceText, walkSourceFiles } from "./helpers/source-files";

const SRC = join(__dirname, "..");
const TAGS = ["Button", "ConfirmButton"] as const;
const HEIGHT_CLASS =
  /(?:^|[\s"'`{(,])(?:[a-z0-9-]+(?:\[[^\]]*\])?:)*(?:min-h|h|size|py)-(?:\[[^\]]+\]|[0-9.]+|control(?:-compact)?|px|full|auto|fit|screen)(?=[\s"'`)},]|$)/;

/** A height class behind a width breakpoint, with or without further variants. */
const WIDTH_SWITCHED_HEIGHT =
  /(?:^|[\s"'`{(,])(?:[a-z0-9-]+(?:\[[^\]]*\])?:)*(?:max-)?(?:xs|sm|md|lg|xl|2xl):(?:[a-z0-9-]+(?:\[[^\]]*\])?:)*(?:min-h|h|size)-(?:\[[^\]]+\]|\([^)]+\)|[0-9.]+|control(?:-compact)?|px|full|auto|fit|screen)(?=[\s"'`)},]|$)/;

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
 * The `className` value of an opening tag, or "" without one. The tag's own
 * attribute only: a `className` inside another prop's braces (the glyph in
 * `icon={<Trash2 className="size-4" />}`) belongs to that element.
 */
function classNameOf(tag: string): string {
  let at = -1;
  for (let i = 0, depth = 0; i < tag.length; i++) {
    if (tag[i] === "{") depth++;
    else if (tag[i] === "}") depth--;
    else if (depth === 0 && /^\sclassName=/.test(tag.slice(i, i + 11))) {
      at = i;
      break;
    }
  }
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
  matcher: RegExp = HEIGHT_CLASS,
): string[] {
  const hits: string[] = [];
  for (const { path, source } of files) {
    for (const tag of TAGS) {
      const re = new RegExp(`<${tag}(?=[\\s>/])`, "g");
      let m: RegExpExecArray | null;
      while ((m = re.exec(source))) {
        if (matcher.test(classNameOf(openingTag(source, m.index)))) {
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
    expect(probe('icon={<X className="size-4" />}')).toBe(0);
    expect(probe('icon={<X className="size-4" />} className="h-9"')).toBe(1);
  });

  it("no button height is switched on width", () => {
    const probe = (className: string) =>
      findHeightOverrides(
        [{ path: "probe.tsx", source: `<Button ${className}>x</Button>` }],
        WIDTH_SWITCHED_HEIGHT,
      ).length;
    expect(probe('className="min-h-11 sm:min-h-9"')).toBe(1);
    expect(probe('className={cn("gap-2", open && "sm:size-9")}')).toBe(1);
    expect(probe('className="max-sm:size-11"')).toBe(1);
    expect(probe('className="sm:pointer-fine:h-8"')).toBe(1);
    expect(probe('className="dark:md:h-(--control-h)"')).toBe(1);
    expect(probe('className="desk:h-control-compact sm:px-3"')).toBe(0);
    expect(probe('className="min-h-11 sm:w-auto"')).toBe(0);
    // The sweep reads the same files the count below proves non-empty.
    expect(files.length).toBeGreaterThan(300);
    expect(findHeightOverrides(files, WIDTH_SWITCHED_HEIGHT)).toEqual([]);
  });

  it("the count of hand-set heights does not grow", () => {
    const hits = findHeightOverrides(files);
    // A sweep that finds nothing is a broken matcher, not a clean tree.
    expect(hits.length).toBeGreaterThan(20);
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
