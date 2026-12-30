/**
 * The documents vault, the Coach, the metric pages, the emergency card and
 * the admin sections load no schema library in the browser.
 *
 * Both routes reached zod through a constant: the list of document kinds, the
 * bulk limit, the attachment cap, the Coach data clusters, a conversation
 * title length, the ordering of report leaves. Each of those sat in a schema
 * module, so importing the number imported the library with it, on two of the
 * heaviest client routes (up to 89 KB gzip per route). The constants live in
 * zod-free modules now, re-exported by the schema modules for server code, and
 * the server parses what the client sends anyway.
 *
 * What this walks: the static import graph from each route's `page.tsx`, with
 * TypeScript's own parser. From the first `"use client"` module on, every
 * module it reaches statically ships to the browser; none of them may import
 * `zod`. Type-only imports are skipped (they vanish at build). A dynamic
 * `import()` is skipped too: it is a separate chunk, loaded when the code
 * that asks for it runs (the chart runtime is one), and not part of the
 * route's first load. That is the limit of this guard, stated: a lazily
 * loaded chunk may still carry zod.
 */
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import ts from "typescript";
import { readSource, readSourceText } from "./helpers/source-files";

const ROOT = join(__dirname, "..", "..");

function resolve(spec: string, from: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(ROOT, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = normalize(join(dirname(from), spec));
  else return null;
  for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
    const candidate = base + ext;
    if (/\.tsx?$/.test(candidate) && existsSync(candidate)) return candidate;
  }
  return null;
}

/** Value-level static imports and re-exports of one module. */
function staticImports(source: string, file: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false);
  const specs: string[] = [];
  for (const node of sf.statements) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (clause?.isTypeOnly) continue;
      const named = clause?.namedBindings;
      if (
        clause &&
        !clause.name &&
        named &&
        ts.isNamedImports(named) &&
        named.elements.length > 0 &&
        named.elements.every((e) => e.isTypeOnly)
      ) {
        continue;
      }
      specs.push((node.moduleSpecifier as ts.StringLiteral).text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      if (node.isTypeOnly) continue;
      const clause = node.exportClause;
      if (
        clause &&
        ts.isNamedExports(clause) &&
        clause.elements.length > 0 &&
        clause.elements.every((e) => e.isTypeOnly)
      ) {
        continue;
      }
      specs.push((node.moduleSpecifier as ts.StringLiteral).text);
    }
  }
  return specs;
}

function isClient(source: string): boolean {
  return /^\s*["']use client["']/.test(source);
}

/** Client modules reached from `entry` that import zod, with one path each. */
function clientZodImports(entry: string): { file: string; path: string[] }[] {
  const seen = new Map<string, boolean>();
  const parent = new Map<string, string>();
  const stack: [string, boolean][] = [[join(ROOT, entry), false]];
  const hits: string[] = [];
  let walked = 0;
  while (stack.length > 0) {
    const [file, inClient] = stack.pop()!;
    const prior = seen.get(file);
    if (prior === true || (prior === false && !inClient)) continue;
    const source = readSourceText(file);
    const client = inClient || isClient(source);
    seen.set(file, client);
    walked += 1;
    for (const spec of staticImports(source, file)) {
      if (client && (spec === "zod" || spec.startsWith("zod/"))) {
        hits.push(file);
      }
      const next = resolve(spec, file);
      if (!next) continue;
      if (!parent.has(next)) parent.set(next, file);
      stack.push([next, client]);
    }
  }
  if (walked < 20)
    throw new Error(`walked only ${walked} modules from ${entry}`);
  return [...new Set(hits)].map((file) => {
    const path: string[] = [];
    let cursor: string | undefined = file;
    while (cursor && path.length < 10) {
      path.push(cursor.slice(ROOT.length + 1));
      cursor = parent.get(cursor);
    }
    return { file: file.slice(ROOT.length + 1), path };
  });
}

/** Every module `entry` reaches through value-level static imports. */
function staticClosure(entry: string): Set<string> {
  const seen = new Set<string>();
  const stack = [join(ROOT, entry)];
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of staticImports(readSourceText(file), file)) {
      const next = resolve(spec, file);
      if (next) stack.push(next);
    }
  }
  return new Set([...seen].map((f) => f.slice(ROOT.length + 1)));
}

const SUB_PAGE_TABLE = "src/lib/insights/sub-page-metric.ts";

describe("the app shell", () => {
  // The shell is in the first load of every page. It reads page paths only;
  // reaching the link registry (`hrefs.ts`) put the metric sub-page table and
  // the Coach source map into every page, about 7 KB raw. Page paths live in
  // the import-free `src/lib/links/pages.ts`.
  it("does not reach the metric sub-page table", () => {
    const closure = staticClosure("src/components/layout/auth-shell.tsx");
    expect(closure.has("src/components/layout/full-bleed.ts")).toBe(true);
    expect([...closure].filter((f) => f === SUB_PAGE_TABLE)).toEqual([]);
  });

  // What the shell only needs on a tap loads on demand (`*.lazy.tsx`,
  // `use-idle-preload.ts`), and what it needs one constant of comes from an
  // import-free module. Each entry sat in the first load of every page.
  const ON_DEMAND = [
    // The add menu, the "More" sheet and the day's sheet frame, and with
    // them the sheet primitives.
    "src/components/layout/capture-picker.tsx",
    "src/components/layout/more-sheet.tsx",
    "src/components/day/day-sheet.tsx",
    "src/components/measurements/measurement-form-types.ts",
    "src/components/ui/responsive-sheet.tsx",
    "src/components/ui/sheet.tsx",
    // The Settings half of the theme choice; the menus list it as rows.
    "src/components/layout/theme-segmented.tsx",
    "src/components/ui/segmented.tsx",
    // Read for one check each: the stored registry, "is this the setup flow".
    "src/lib/medications/leaflet-registries.ts",
    "src/lib/onboarding/needs.ts",
    // The web-vitals library, used by one page load in ten.
    "src/components/monitoring/web-vitals-beacon.tsx",
  ];
  it("keeps what opens on a tap out of every page's first load", () => {
    const shell = [
      "src/components/providers.tsx",
      "src/components/layout/auth-shell.tsx",
      "src/components/monitoring/web-vitals-reporter.tsx",
    ].flatMap((entry) => [...staticClosure(entry)]);
    expect(shell).toContain("src/components/layout/capture-picker.lazy.tsx");
    expect(shell).toContain("src/components/layout/capture-kinds.ts");
    expect(
      ON_DEMAND.filter((file) => shell.includes(file)),
      "Import it through its .lazy module, or move the constant the shell needs into an import-free module.",
    ).toEqual([]);
    // A renamed file would pass above for the wrong reason.
    expect(ON_DEMAND.filter((f) => !existsSync(join(ROOT, f)))).toEqual([]);
  });

  // `next/dynamic` throws a file that did not arrive into the page, and the
  // shell has no boundary above it: the whole app became the error screen.
  // These load through `on-demand.ts` or a caught `import()`.
  it("survives a part that does not arrive", () => {
    const offenders = [
      "src/components/layout/capture-picker.lazy.tsx",
      "src/components/layout/more-sheet.lazy.tsx",
      "src/components/day/day-layer.tsx",
      "src/components/monitoring/web-vitals-reporter.tsx",
    ].filter((file) =>
      readSource(file, "import(").includes('from "next/dynamic"'),
    );
    expect(offenders).toEqual([]);
  });
});

describe("client routes without the schema library", () => {
  for (const route of [
    "src/app/documents/page.tsx",
    "src/app/coach/page.tsx",
    "src/app/coach/conversations/page.tsx",
    // The metric sub-pages read the plausibility band through the value
    // domain (`src/lib/measurements/value-ranges.ts`), and the values list
    // checks its segment against the type label map.
    "src/app/insights/pulse/page.tsx",
    "src/app/insights/values/[type]/page.tsx",
    // The emergency card read its field list from the schema module of its
    // link and Wallet routes (about 30 KB gzip of zod on the card's first
    // load); the list is in `src/lib/emergency-card/field-constants.ts` now.
    "src/app/emergency-card/page.tsx",
    // Each of these read a list or a limit from a module that also built the
    // request schemas (about 32 KB gzip of zod per route): the mood sources,
    // the symptom icons, the imaging modalities, the sports, the delivery
    // forms, the name length, the seizure vocabulary.
    "src/app/mood/page.tsx",
    "src/app/cycle/page.tsx",
    "src/app/illness/page.tsx",
    "src/app/illness/[id]/page.tsx",
    "src/app/imaging/page.tsx",
    "src/app/insights/workouts/page.tsx",
    "src/app/insights/workouts/[id]/page.tsx",
    "src/app/medications/[id]/page.tsx",
    "src/app/onboarding/[step]/page.tsx",
    "src/app/seizures/page.tsx",
    // The admin route loads its sections lazily; its own frame stays
    // zod-free, and the audit log writes its CSV through `src/lib/csv.ts`
    // rather than the export formatters.
    "src/app/admin/[section]/renderer.tsx",
    "src/components/admin/login-overview-section.tsx",
  ]) {
    it(`${route} ships no zod in its static client graph`, () => {
      const hits = clientZodImports(route);
      expect(
        hits.map((h) => h.path.join(" <- ")),
        "Move the constant the client needs into a zod-free module (see src/lib/documents/inbound-constants.ts) and re-export it from the schema module.",
      ).toEqual([]);
    });
  }

  it("sees a zod import where one is", () => {
    expect(
      staticClosure("src/lib/links/metric-hrefs.ts").has(SUB_PAGE_TABLE),
    ).toBe(true);
    // The schema module is zod by definition; walked as a client entry it
    // must be reported, or the walk above proves nothing.
    const probe = join(ROOT, "src/lib/validations/inbound-documents.ts");
    const source = readSourceText(probe);
    expect(staticImports(source, probe).some((s) => s.startsWith("zod"))).toBe(
      true,
    );
    expect(
      staticImports(
        'import type { A } from "zod";\nimport { type B } from "zod";\nimport { c } from "zod/v4";\nexport { d } from "./x";\nexport type { E } from "./y";',
        "probe.ts",
      ),
    ).toEqual(["zod/v4", "./x"]);
  });
});

// Every number field parses what was typed (`entry-units.ts`). Taken from the
// CSV reader and the value domain, that brought the plausibility table, the
// unit map and the time zone maths into the first load of each page with one.
describe("a number field", () => {
  const LEAVES = [
    "src/lib/measurements/locale-number.ts",
    "src/lib/measurements/integer-types.ts",
  ];

  it.each(LEAVES)("%s imports nothing", (file) => {
    expect([...staticClosure(file)]).toEqual([file]);
  });

  it("does not reach the CSV reader or the value tables", () => {
    const closure = staticClosure("src/lib/measurements/entry-units.ts");
    expect([...closure]).toEqual(expect.arrayContaining(LEAVES));
    const heavy = [
      "src/lib/import/csv-values.ts",
      "src/lib/measurements/value-domain.ts",
      "src/lib/measurements/value-ranges.ts",
      "src/lib/measurements/unit-map.ts",
      "src/lib/tz/wall-clock.ts",
    ];
    expect(heavy.filter((file) => closure.has(file))).toEqual([]);
    // A renamed file would pass above for the wrong reason.
    expect(heavy.filter((f) => !existsSync(join(ROOT, f)))).toEqual([]);
  });
});
