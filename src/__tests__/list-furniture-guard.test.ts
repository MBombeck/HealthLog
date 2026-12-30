/**
 * The furniture around a data list is one piece: the heading above a group is
 * `ListHeading` (`ui/list-row.tsx`), and the search field over a list is
 * `FilterBarSearch` (`ui/filter-bar-search.tsx`). Both existed; most pages built their
 * own instead, so the same group heading came in seven sizes and colours and
 * the same search field was copied five times, each copy a little different.
 *
 * Two sweeps, comments stripped:
 *
 * - `type="search"` appears only in `ui/filter-bar-search.tsx` and in the pickers
 *   listed below (a field inside a sheet or a menu that searches a choice, not
 *   a list on the page). The list may only shrink: an entry whose file no
 *   longer carries the field fails, so a picker moved onto the shared field
 *   leaves the list in the same change.
 *   The same holds for a field built from the lucide magnifier and `Input`
 *   without the attribute.
 * - In the data-page folders, a hand-written `<h2>` / `<h3>` is counted per
 *   file against the ceilings below, which may only go down. The headings
 *   left are not group headings (a sheet's section, a day inside a list).
 *   A group heading is `ListHeading`, and `SectionHeading` (the heading of
 *   the Insights and Settings sections) stays off these pages.
 */
import { describe, expect, it } from "vitest";
import { join } from "node:path";

import { scanSourceMatches } from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

const isProduction = (rel: string) =>
  !rel.includes("__tests__") &&
  !/\.(test|spec)\.tsx?$/.test(rel) &&
  !rel.startsWith("generated/");

/** Fields that search a choice inside a picker, sheet or admin tool. */
const SEARCH_PICKERS = new Set([
  "components/admin/app-log-preview-section.tsx",
  "components/admin/login-overview-section.tsx",
  "components/documents/document-picker-sheet.tsx",
  "components/documents/sources/document-source-picker.tsx",
  "components/insights/coach-panel/attachment-picker.tsx",
  "components/links/entity-link-picker.tsx",
  "components/mood/mood-tag-icon-picker.tsx",
  "components/mood/mood-tag-picker.tsx",
  "components/settings/import-panel/daylio-activity-mapping.tsx",
  "components/symptoms/symptom-picker.tsx",
]);

const SHARED_SEARCH = "components/ui/filter-bar-search.tsx";

/** The folders that render a page's data lists. */
const DATA_PAGE_DIRS = [
  "app/coach/",
  "app/insights/workouts/",
  "components/documents/",
  "components/encounters/",
  "components/illness/",
  "components/imaging/",
  "components/labs/",
  "components/medications/",
  "components/practitioners/",
  "components/symptoms/",
  "components/vaccinations/",
];

/** Hand-written headings left in those folders; each number only goes down. */
const HEADING_CEILING: Record<string, number> = {
  // The documents section of the exam sheet.
  "components/imaging/imaging-documents.tsx": 1,
  // A month inside the dose history sheet.
  "components/medications/dose-history-ledger.tsx": 1,
  // A section card's own title, and the wizard step title.
  "components/medications/medication-detail-section.tsx": 1,
  "components/medications/wizard/medication-wizard-dialog.tsx": 1,
  // A day inside the recent-symptoms list and the episode card.
  "components/symptoms/episode-symptoms-card.tsx": 1,
  "components/symptoms/symptoms-section.tsx": 1,
};

describe("list furniture", () => {
  it("builds every list search field from FilterBarSearch", () => {
    const hits = scanSourceMatches(SRC, /type="search"/g, {
      fileFloor: 2000,
      matchFloor: SEARCH_PICKERS.size + 1,
      include: isProduction,
      stripComments: true,
    });
    const files = new Set(hits.map((h) => h.file));
    const handBuilt = [...files].filter(
      (f) => f !== SHARED_SEARCH && !SEARCH_PICKERS.has(f),
    );
    expect(handBuilt, "use FilterBarSearch from ui/filter-bar-search").toEqual(
      [],
    );
    expect(files.has(SHARED_SEARCH)).toBe(true);
    const stale = [...SEARCH_PICKERS].filter((f) => !files.has(f));
    expect(stale, "drop these from SEARCH_PICKERS").toEqual([]);
  });

  it("builds no search field from a magnifier and a bare Input", () => {
    // The copy without `type="search"`: the lucide magnifier beside the
    // shared `Input`. Only the shared field and the pickers carry both.
    const scan = (pattern: RegExp, matchFloor: number) =>
      new Set(
        scanSourceMatches(SRC, pattern, {
          fileFloor: 1000,
          matchFloor,
          include: (rel) => isProduction(rel) && rel.endsWith(".tsx"),
          stripComments: true,
        }).map((h) => h.file),
      );
    const magnifier = scan(
      /import \{[^}]*\bSearch\b[^}]*\} from "lucide-react"/g,
      5,
    );
    const input = scan(/from "@\/components\/ui\/input"/g, 5);
    const both = [...magnifier].filter((f) => input.has(f));
    expect(both).toContain(SHARED_SEARCH);
    const handBuilt = both.filter(
      (f) => f !== SHARED_SEARCH && !SEARCH_PICKERS.has(f),
    );
    expect(handBuilt, "use FilterBarSearch from ui/filter-bar-search").toEqual(
      [],
    );
  });

  it("heads every list group with ListHeading", () => {
    const hits = scanSourceMatches(SRC, /<h[23][\s>]/g, {
      // The data-page folders alone.
      fileFloor: 150,
      matchFloor: 1,
      include: (rel) =>
        isProduction(rel) &&
        rel.endsWith(".tsx") &&
        DATA_PAGE_DIRS.some((dir) => rel.startsWith(dir)),
      stripComments: true,
    });
    const perFile = new Map<string, number>();
    for (const h of hits) perFile.set(h.file, (perFile.get(h.file) ?? 0) + 1);
    const over = [...perFile]
      .filter(([file, n]) => n > (HEADING_CEILING[file] ?? 0))
      .map(([file, n]) => `${file}: ${n}`);
    expect(over, "a group heading is ListHeading (ui/list-row)").toEqual([]);
    const loose = Object.entries(HEADING_CEILING)
      .filter(([file, n]) => (perFile.get(file) ?? 0) < n)
      .map(([file]) => file);
    expect(loose, "lower these ceilings").toEqual([]);
  });

  it("keeps SectionHeading off the data pages", () => {
    // SectionHeading heads the sections of Insights and Settings. Over a
    // page's own records, rows or record cards, the heading is ListHeading.
    const SETTINGS_TABS = new Set([
      "components/medications/detail/settings/settings-tab.tsx",
    ]);
    const hits = scanSourceMatches(SRC, /<SectionHeading\b/g, {
      fileFloor: 150,
      matchFloor: 1,
      include: (rel) =>
        isProduction(rel) && DATA_PAGE_DIRS.some((d) => rel.startsWith(d)),
      stripComments: true,
    });
    const files = new Set(hits.map((h) => h.file));
    expect([...files].filter((f) => !SETTINGS_TABS.has(f))).toEqual([]);
    const stale = [...SETTINGS_TABS].filter((f) => !files.has(f));
    expect(stale, "drop these from SETTINGS_TABS").toEqual([]);
  });

  it("keeps the heading level out of the call sites", () => {
    // `const Heading = level` beside a group header is the same hand-built
    // heading behind a variable.
    const hits = scanSourceMatches(SRC, /const Heading\s*=|<ListHeading\b/g, {
      fileFloor: 150,
      matchFloor: 1,
      include: (rel) =>
        isProduction(rel) && DATA_PAGE_DIRS.some((d) => rel.startsWith(d)),
      stripComments: true,
    });
    const variables = hits.filter((h) => h.text.startsWith("const"));
    expect(variables.map((h) => `${h.file}:${h.line}`)).toEqual([]);
  });
});
