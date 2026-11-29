/**
 * The admin section route loads one section, not all of them.
 *
 * `/admin/[section]` is one route for every admin slug, so whatever the
 * renderer imports statically is on the first load of every admin page.
 * With all section components imported at the top, opening "About" shipped
 * every admin card, the backup upload flow, the audit-log CSV writer and zod
 * through their request schemas: 428 KB gzip on a local build, 311 with
 * the sections split. Each slug now has one loader of `import()` calls;
 * this pins both halves: no section or card module imported statically, and
 * a loader for every slug.
 */
import { describe, expect, it } from "vitest";

import { readSource } from "@/__tests__/helpers/source-files";
import { ADMIN_SECTION_SLUGS } from "@/components/admin/section-slugs";

const RENDERER = "src/app/admin/[section]/renderer.tsx";

/** What the renderer may import statically: the frame, not the cards. */
const STATIC_ALLOWED = new Set([
  "next/dynamic",
  "react",
  "@/hooks/use-auth",
  "@/components/admin/admin-card-boundary",
  "@/components/admin/section-slugs",
  "@/components/ui/reveal-when-settled",
  "@/components/ui/skeleton",
]);

function staticImports(src: string): string[] {
  return [...src.matchAll(/^import\s[^;]*?from\s+["']([^"']+)["']/gm)].map(
    (m) => m[1],
  );
}

describe("admin section renderer", () => {
  const src = readSource(RENDERER, ["const LOADERS", "AdminSectionRenderer"]);

  it("imports no section or card statically", () => {
    const imports = staticImports(src);
    expect(imports.length).toBeGreaterThan(3);
    expect(
      imports.filter((spec) => !STATIC_ALLOWED.has(spec)),
      "Load the section through its slug's loader in LOADERS, not a top-level import.",
    ).toEqual([]);
  });

  it("has a loader with an import() for every slug", () => {
    const loaders = src.slice(src.indexOf("const LOADERS"));
    for (const slug of ADMIN_SECTION_SLUGS) {
      const key = new RegExp(
        `(?:^|\\s)["']?${slug.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&")}["']?: \\(\\) =>\\s*(?:Promise\\.all\\(\\[\\s*)?import\\(`,
        "m",
      );
      expect(loaders, `no lazy loader for ${slug}`).toMatch(key);
    }
  });

  it("sees a static section import where one is", () => {
    expect(
      staticImports(
        'import { A } from "@/components/admin/backups-section";\nimport {\n  B,\n} from "react";',
      ),
    ).toEqual(["@/components/admin/backups-section", "react"]);
  });
});
