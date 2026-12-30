/**
 * A class name that looks like one of the project's own utilities is one
 * `globals.css` defines.
 *
 * Tailwind drops a class it does not know without a word. The questionnaire
 * cards on the wellbeing page carried `cols-by-count-2 grid gap-4` long after
 * the `cols-by-count-*` utilities had been replaced by `card-grid-2`: the
 * grid had no columns, so four cards stood in one full-width stack at
 * 1440 px while the same cards for medications stood two abreast. Nothing
 * failed, because a missing utility is not an error anywhere.
 *
 * What is read: every `.ts` / `.tsx` file under `src/` outside tests and the
 * generated client, comments included (a comment that names a utility which
 * no longer exists sends the next reader looking for it). A token counts
 * when it belongs to a family of own utilities: one of the stems below, or
 * the name of any `@utility` in `globals.css`, alone or followed by
 * `-<suffix>`. Each must be defined there, as an `@utility` or a plain
 * `.class` rule.
 *
 * Not matched (stated, not hidden): a class assembled at runtime
 * (`card-grid-${n}`), and an own utility outside these families that was
 * never defined under any name. A custom property (`--scroll-fade-start`)
 * and a `data-slot` value are not classes and are skipped.
 */
import { createRequire } from "node:module";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { readSourceText, walkSourceFiles } from "./helpers/source-files";

const SRC = join(process.cwd(), "src");
const CSS = join(SRC, "app/globals.css");

/** Families that have had members: a dead one still has to be recognised. */
const STEMS = ["card-grid", "cols-by", "beside-action", "scroll-fade"];

function definedIn(css: string): Set<string> {
  const names = new Set<string>();
  for (const m of css.matchAll(/^@utility\s+([a-z][a-z0-9-]*)\s*\{/gm)) {
    names.add(m[1]!);
  }
  for (const m of css.matchAll(/(?:^|[\s,>+~(])\.([a-z][a-z0-9-]*)/gm)) {
    names.add(m[1]!);
  }
  return names;
}

function utilityNames(css: string): string[] {
  return [...css.matchAll(/^@utility\s+([a-z][a-z0-9-]*)\s*\{/gm)].map(
    (m) => m[1]!,
  );
}

function findDead(
  files: { path: string; source: string }[],
  css: string,
): string[] {
  const defined = definedIn(css);
  const stems = [...new Set([...STEMS, ...utilityNames(css)])]
    // Longest first, so `card-grid-2` is read whole and not as `card-grid`.
    .sort((a, b) => b.length - a.length)
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const token = new RegExp(
    `(?<![\\w-])(?:${stems.join("|")})(?:-[a-z0-9]+)*(?![\\w-])`,
    "g",
  );
  const hits: string[] = [];
  for (const { path, source } of files) {
    for (const m of source.matchAll(token)) {
      if (defined.has(m[0])) continue;
      const before = source.slice(Math.max(0, m.index - 12), m.index);
      if (/data-slot=["'{]*$/.test(before)) continue;
      const line = source.slice(0, m.index).split("\n").length;
      hits.push(`${path}:${line} ${m[0]}`);
    }
  }
  return hits;
}

describe("own utility classes are defined", () => {
  const css = readSourceText(CSS);
  const files = walkSourceFiles(SRC, { floor: 2500 })
    .filter(
      (p) =>
        !p.includes("__tests__/") &&
        !/\.test\.tsx?$/.test(p) &&
        !p.startsWith("generated/"),
    )
    .map((path) => ({ path, source: readSourceText(join(SRC, path)) }));

  it("the matcher sees a dead name and passes a live one", () => {
    const probe = (source: string) =>
      findDead([{ path: "probe.tsx", source }], css);
    expect(probe('<div className="cols-by-count-2 grid gap-4" />')).toEqual([
      "probe.tsx:1 cols-by-count-2",
    ]);
    expect(probe('cn("grid", wide && "card-grid-4")')).toHaveLength(1);
    expect(probe('"scroll-fade-y flex"')).toHaveLength(1);
    expect(probe('<div className="card-grid-2 grid gap-4" />')).toEqual([]);
    expect(probe('"beside-action" "scroll-fade-x" "card-grid"')).toEqual([]);
    expect(probe('style={{ "--scroll-fade-start": 0 }}')).toEqual([]);
    expect(probe('<span data-slot="card-grid-cell" />')).toEqual([]);
  });

  it("reads the utilities the stylesheet defines", () => {
    const names = utilityNames(css);
    expect(names).toEqual(
      expect.arrayContaining([
        "card-grid",
        "card-grid-2",
        "beside-action",
        "scroll-fade-x",
      ]),
    );
  });

  it("no imported stylesheet defines one of them a second time", () => {
    // Tailwind keeps both rules of one name, and the other one's mask stayed
    // on for browsers ours leaves alone.
    const require = createRequire(join(process.cwd(), "package.json"));
    const imported = [...css.matchAll(/^@import "([a-z][^"]*)"/gm)]
      .map((m) => m[1]!)
      .filter((name) => name !== "tailwindcss");
    const theirs = imported.flatMap((name) =>
      [
        ...readSourceText(require.resolve(name)).matchAll(
          /@utility\s+([a-z][a-z0-9-]*)/g,
        ),
      ].map((m) => m[1]!),
    );
    expect(theirs.length).toBeGreaterThan(20);
    expect(utilityNames(css).filter((n) => theirs.includes(n))).toEqual([]);
  });

  it("no source file uses an own utility that is not defined", () => {
    // A sweep that finds no use at all is a broken matcher, not a clean tree.
    const uses = files.filter(({ source }) =>
      /(?<![\w-])card-grid(?:-2)?(?![\w-])/.test(source),
    );
    expect(uses.length).toBeGreaterThan(5);
    expect(
      findDead(files, css),
      "These class names look like own utilities but globals.css defines " +
        "none of them, so they do nothing. Use the utility that exists " +
        "(`card-grid`, `card-grid-2`, …) or define the one that is meant.",
    ).toEqual([]);
  });
});
