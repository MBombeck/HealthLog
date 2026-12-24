/**
 * THE RULE: every page names itself in the document title.
 *
 * Next's route announcer speaks a client navigation only when
 * `document.title` changes. The root layout's title is one word for every
 * page, so a screen reader heard nothing when the page changed (WCAG 2.4.2),
 * and history, tabs and bookmarks listed one name for everything. The ways a
 * page gets its name are in `src/lib/navigation/route-title.ts`; this guard
 * holds every page route to one of them:
 *
 *   1. The app shell names it after the navigation destination it sits under
 *      (`navRouteTitleKey`), or a shell below it does from its own list
 *      (Settings, Admin, the Insights sub-pages).
 *   2. Its page or a layout of its own segment exports a metadata title.
 *   3. It only redirects, declared below with the reason.
 *
 * Each Insights page with a fixed segment also needs a name of its own, so
 * moving between two of them is announced at all.
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  readSource,
  requireFloor,
  stripComments,
  walkSourceFiles,
} from "@/__tests__/helpers/source-files";
import {
  INSIGHTS_EXTRA_PAGES,
  insightsPageTitleKey,
} from "@/components/insights/insights-page-title";
import { navRouteTitleKey } from "@/components/layout/nav-model";
import { SUB_PAGE_SLUGS } from "@/lib/insights/sub-page-metric";

import en from "../../messages/en.json";

const ROOT = process.cwd();

function lookup(key: string): string | undefined {
  let node: unknown = en;
  for (const part of key.split(".")) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string" ? node : undefined;
}

/** Pages that render nothing of their own and only send the visitor on. */
const REDIRECT_ONLY: Readonly<Record<string, string>> = {
  "/settings": "Forwards to the first Settings section.",
  "/insights/health-score": "Forwards to the Health score's page.",
  "/onboarding": "Forwards to the screen the setup flow resumes on.",
  "/onboarding/server": "Forwards to the server setup step that is due.",
  "/claim/[token]": "The handover link's edge hop onto /auth/claim.",
};

/**
 * Shells that name their pages from their own list. The page must render the
 * shell (directly or through the one component it delegates to), and the
 * shell must claim the title.
 */
const NAMING_SHELLS: ReadonlyArray<{
  prefix: string;
  component: string;
  file: string;
}> = [
  {
    prefix: "/settings/",
    component: "<SettingsShell",
    file: "src/components/settings/settings-shell.tsx",
  },
  {
    prefix: "/admin",
    component: "<AdminShell",
    file: "src/components/admin/admin-shell.tsx",
  },
];

const PAGE_FILES: readonly string[] = requireFloor(
  "app page files",
  walkSourceFiles(join(ROOT, "src/app"), { floor: 100 }).filter(
    (rel) =>
      (rel === "page.tsx" || rel.endsWith("/page.tsx")) &&
      !rel.startsWith("api/"),
  ),
  100,
);

function routeOf(file: string): string {
  const dir = file === "page.tsx" ? "" : file.replace(/\/page\.tsx$/, "");
  const route = `/${dir}`.replace(/\/\([^)]+\)/g, "");
  return route === "" ? "/" : route;
}

/** A dynamic segment filled with a sample value, as a real path has one. */
function samplePath(route: string): string {
  return route.replace(/\[\.{0,3}([^\]]+)\]/g, "$1-sample");
}

function source(rel: string): string {
  return stripComments(readSource(rel, /\S/), rel);
}

const LOCAL_IMPORT = /from\s+"((?:@\/|\.\.?\/)[^"]+)"/g;

/** The page file plus the local modules it imports, one level deep. */
function pageWithImports(file: string): string {
  const rel = `src/app/${file}`;
  const text = source(rel);
  const dir = rel.slice(0, rel.lastIndexOf("/"));
  const imported = [...text.matchAll(LOCAL_IMPORT)].flatMap(([, spec]) => {
    const base = spec.startsWith("@/")
      ? `src/${spec.slice(2)}`
      : join(dir, spec).split("\\").join("/");
    for (const candidate of [
      `${base}.tsx`,
      `${base}.ts`,
      `${base}/index.tsx`,
      `${base}/index.ts`,
    ]) {
      try {
        return [source(candidate)];
      } catch {
        // not this spelling
      }
    }
    return [];
  });
  return [text, ...imported].join("\n");
}

const METADATA_TITLE =
  /export\s+(?:async\s+)?function\s+generateMetadata[\s\S]*?(?:routeTitleMetadata\(|\btitle\s*:)|export\s+const\s+metadata\b[^;]*\btitle\s*:/;

/** The page, or a layout of a segment below the root, exports a title. */
function hasOwnMetadataTitle(file: string): boolean {
  const segments = file.split("/").slice(0, -1);
  const candidates = [`src/app/${file}`];
  for (let i = segments.length; i > 0; i -= 1) {
    candidates.push(`src/app/${segments.slice(0, i).join("/")}/layout.tsx`);
  }
  return candidates.some((rel) => {
    try {
      return METADATA_TITLE.test(source(rel));
    } catch {
      return false;
    }
  });
}

function howNamed(file: string): string | null {
  const route = routeOf(file);
  if (route in REDIRECT_ONLY) return "redirect";
  const navKey = navRouteTitleKey(samplePath(route));
  if (navKey !== null && lookup(navKey) !== undefined) return "navigation";
  const shell = NAMING_SHELLS.find(
    (s) => route === s.prefix.replace(/\/$/, "") || route.startsWith(s.prefix),
  );
  if (shell !== undefined && pageWithImports(file).includes(shell.component)) {
    return "shell";
  }
  if (hasOwnMetadataTitle(file)) return "metadata";
  return null;
}

describe("every page route names itself", () => {
  it.each(PAGE_FILES)("%s", (file) => {
    expect(
      howNamed(file),
      `${routeOf(file)} has no document title: put it under a navigation destination, render it in a naming shell, export a metadata title (routeTitleMetadata) from the page or a layout of its segment, or declare it in REDIRECT_ONLY`,
    ).not.toBeNull();
  });

  it("finds pages named every way", () => {
    const ways = new Set(PAGE_FILES.map(howNamed));
    for (const way of ["navigation", "shell", "metadata", "redirect"]) {
      expect(ways, way).toContain(way);
    }
  });

  it("declares no redirect that renders a page", () => {
    for (const route of Object.keys(REDIRECT_ONLY)) {
      const file = PAGE_FILES.find((f) => routeOf(f) === route);
      expect(file, route).toBeDefined();
      const text = source(`src/app/${file}`);
      expect(text, route).toMatch(/\b(?:permanentRedirect|redirect)\(/);
      expect(text, `${route} renders markup`).not.toMatch(/<[A-Za-z]/);
    }
  });
});

describe("the naming shells claim the title", () => {
  it.each(NAMING_SHELLS)("$file", ({ file }) => {
    expect(stripComments(readSource(file, "useDocumentTitle("), file)).toMatch(
      /\buseDocumentTitle\(/,
    );
  });

  it("the app shell names pages after the navigation", () => {
    const shell = "src/components/layout/auth-shell.tsx";
    const text = stripComments(readSource(shell, "navRouteTitleKey("), shell);
    expect(text).toMatch(/\buseShellDocumentTitle\(/);
  });

  it("the Insights shell names its sub-pages", () => {
    const shell = "src/components/insights/insights-layout-shell.tsx";
    const text = stripComments(
      readSource(shell, "useInsightsPageTitle("),
      shell,
    );
    expect(text).toMatch(/\buseInsightsPageTitle\(/);
    const own = "src/components/insights/insights-page-title.ts";
    expect(
      stripComments(readSource(own, "insightsPageTitleKey("), own),
    ).toMatch(/\buseDocumentTitle\(/);
  });
});

/** A nutrient's page is named after its code, so the sample is a real one. */
function insightsSamplePath(route: string): string {
  return samplePath(route.replace("[code]", "vitamin_d"));
}

describe("every Insights page has a name of its own", () => {
  const insightsRoutes = PAGE_FILES.map(routeOf).filter((route) =>
    route.startsWith("/insights/"),
  );

  it("finds the pages", () => {
    expect(insightsRoutes.length).toBeGreaterThanOrEqual(40);
  });

  it.each(insightsRoutes)("%s", (route) => {
    if (route in REDIRECT_ONLY) return;
    const key = insightsPageTitleKey(insightsSamplePath(route));
    expect(key, `${route} has no Insights name`).not.toBeNull();
    expect(lookup(key ?? ""), `${route}: ${key}`).toBeDefined();
  });

  it("names every pill and catalog page", () => {
    for (const slug of [
      ...SUB_PAGE_SLUGS,
      ...INSIGHTS_EXTRA_PAGES.map((p) => p.slug),
    ]) {
      expect(insightsPageTitleKey(`/insights/${slug}`), slug).not.toBeNull();
    }
  });
});

describe("a record's page is not titled like the list it opens from", () => {
  const titleKey = (path: string) =>
    insightsPageTitleKey(path) ?? navRouteTitleKey(path);
  const recordRoutes = PAGE_FILES.map(routeOf).filter(
    (route) =>
      /\/\[[^\]]+\]$/.test(route) &&
      PAGE_FILES.some((f) => routeOf(f) === route.replace(/\/[^/]+$/, "")) &&
      titleKey(samplePath(route)) !== null,
  );

  it("finds the pages", () => {
    expect(recordRoutes).toEqual(
      expect.arrayContaining([
        "/labs/[biomarkerId]",
        "/medications/[id]",
        "/illness/[id]",
        "/insights/workouts/[id]",
      ]),
    );
  });

  it.each(recordRoutes)("%s", (route) => {
    const own = titleKey(insightsSamplePath(route));
    const list = titleKey(route.replace(/\/[^/]+$/, ""));
    expect(own).not.toBe(list);
    expect(lookup(own ?? ""), `${route}: ${own}`).toBeDefined();
  });
});

describe("a score's page is titled by its heading", () => {
  it.each([
    ["sleep", "insights.derived.composite.SLEEP_SCORE.title"],
    ["health", "insights.healthScore.label"],
    ["unknown", "insights.derived.composite.READINESS.title"],
  ])("%s", (slug, key) => {
    expect(insightsPageTitleKey(`/insights/scores/${slug}`)).toBe(key);
  });
});

describe("navRouteTitleKey", () => {
  it.each([
    ["/", "nav.dashboard"],
    ["/labs", "nav.labs"],
    ["/labs/abc", "palette.records.kind.lab"],
    ["/labs/abc/values", "insights.scorePage.allValues"],
    ["/medications/abc", "palette.records.kind.medication"],
    ["/insights/workouts/abc", "nav.insights"],
    ["/emergency-card", "nav.emergencyCard"],
    ["/labsx", null],
    ["/settings/account", null],
    ["/custom-metrics/abc", null],
  ])("%s", (path, key) => {
    expect(navRouteTitleKey(path)).toBe(key);
  });
});
