import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * The vault filter rail's procedure facet, pinned via single-pass static
 * renders (the project's component-test convention; the open-and-pick path is
 * the vault e2e). The rail speaks the shared filter language
 * (`ui/filter-bar.tsx`): the facet is a pill absent when nothing is filed
 * against a procedure, placed between the condition and the year, showing the
 * procedure's heading once one is picked, and cleared by the one reset.
 *
 * Mutation checks (each run, each seen red):
 *   - render the pill with no choices → "renders no procedure control"
 *     goes red;
 *   - pass the raw encounter id as the pill value → "leaves the pill at rest"
 *     goes red.
 */
import { I18nProvider } from "@/lib/i18n/context";
import { DocumentFilterBar } from "../document-filter-bar";
import type { ProcedureFilterChoice } from "../vault-utils";

const KNEE: ProcedureFilterChoice = {
  encounterId: "enc-knee",
  name: "Knee arthroscopy",
  detail: "Knee (left) · 2 Oct 2025",
};

function render({
  procedures = [KNEE],
  activeEncounterId,
  activeCount = 0,
}: {
  procedures?: ProcedureFilterChoice[];
  activeEncounterId?: string;
  activeCount?: number;
} = {}) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <DocumentFilterBar
        searchValue=""
        onSearchChange={() => {}}
        searchInputRef={{ current: null }}
        activeKinds={new Set()}
        onToggleKind={() => {}}
        conditionChips={[{ episodeId: "ep-1", name: "Knee" }]}
        activeEpisodeId={undefined}
        onToggleEpisode={() => {}}
        procedureChips={procedures}
        activeEncounterId={activeEncounterId}
        onToggleEncounter={() => {}}
        years={[2025]}
        activeYear={undefined}
        onToggleYear={() => {}}
        activeCount={activeCount}
        onClearAll={() => {}}
      />
    </I18nProvider>,
  );
}

/** The pill inside the wrapper carrying `data-slot="<slot>"`. */
function pillTag(html: string, slot: string): string {
  const at = html.indexOf(`data-slot="${slot}"`);
  expect(at).toBeGreaterThan(-1);
  const pill = html.indexOf('data-slot="filter-bar-pill"', at);
  return html.slice(html.lastIndexOf("<", pill), html.indexOf(">", pill) + 1);
}

describe("<DocumentFilterBar> procedure facet", () => {
  it("renders no procedure control when nothing is filed against a procedure", () => {
    const html = render({ procedures: [] });
    expect(html).not.toContain('data-slot="document-procedure-filter"');
    // The positive control: the neighbouring facets still render.
    expect(html).toContain('data-slot="document-condition-filter"');
    expect(html).toContain('data-slot="document-year-filter"');
  });

  it("sits between the condition and the year facet in the shared bar", () => {
    const html = render();
    const condition = html.indexOf('data-slot="document-condition-filter"');
    const procedure = html.indexOf('data-slot="document-procedure-filter"');
    const year = html.indexOf('data-slot="document-year-filter"');
    expect(condition).toBeGreaterThan(-1);
    expect(procedure).toBeGreaterThan(condition);
    expect(year).toBeGreaterThan(procedure);
    expect(html).toContain('data-slot="filter-bar"');
    // No facet glyph: the pills say what they are.
    expect(html).not.toContain("lucide-list-filter");
    expect(html).not.toContain("lucide-scissors");
  });

  it("names the facet on the pill while nothing is picked", () => {
    const html = render();
    const tag = pillTag(html, "document-procedure-filter");
    expect(tag).toContain('aria-label="Procedures and surgeries"');
    expect(tag).toContain('data-active="false"');
  });

  it("shows the picked procedure's heading, tinted", () => {
    const html = render({ activeEncounterId: "enc-knee", activeCount: 1 });
    const tag = pillTag(html, "document-procedure-filter");
    expect(tag).toContain(
      'aria-label="Procedures and surgeries: Knee arthroscopy"',
    );
    expect(tag).toContain("border-primary/40 bg-primary/10");
    // The one reset appears for it like for any other facet.
    expect(html).toContain(">Reset<");
  });

  it("leaves the pill at rest for a filtered visit that is not a choice", () => {
    // A routine visit reached from its own row filters the list but is not a
    // procedure: the facet must not claim it.
    const html = render({ activeEncounterId: "enc-routine", activeCount: 1 });
    const tag = pillTag(html, "document-procedure-filter");
    expect(tag).toContain('aria-label="Procedures and surgeries"');
    expect(tag).not.toContain("enc-routine");
    expect(tag).toContain('data-active="false"');
  });
});
