/**
 * Structural guard: every structured leaf the catalogue declares either
 * reaches the clinician view, or has a written, enforced reason why it cannot.
 *
 * Eleven leaves were selectable on a share link and invisible on the page it
 * served. Each of them had a control and a gating path in the aggregator, so `doctor-report-control-gating-guard.test.ts` was
 * satisfied and stayed satisfied: it connects the picker to the aggregator,
 * and nothing connected either to the page. The two lists sat beside each
 * other for eleven releases without a test that could see both. The PDF and
 * the bundle have the same guard beside this one
 * (`report-leaf-format-guard.test.ts`), over the same fixtures.
 *
 * This file is that connection. It is a pair guard in the same sense: one end
 * is `STRUCTURED_LEAF_GROUP`, the other is HTML rendered by the real
 * `<ClinicianView>` over a real fixture. It proves four things per leaf.
 *
 *   1. `DISPOSITIONS` (`helpers/report-leaf-fixtures.ts`) is
 *      `Record<StructuredLeafId, …>`, so a new
 *      structured leaf cannot be added to the catalogue without deciding here
 *      whether it renders — and saying so — or `pnpm typecheck` fails. That is
 *      the lock, and it is the compiler's, not this suite's.
 *   2. A leaf marked `rendered` actually renders: its fixture's own marker
 *      appears in the page HTML.
 *   3. Removing exactly that leaf from the frozen selection removes the
 *      marker, with the payload left untouched. This is the both-ends half —
 *      a section that reads only "is there data" would pass (2) and fail (3),
 *      and several did before `LeafScope`.
 *   4. A leaf marked `refused` is refused where the disposition says it is,
 *      by reading `SHARE_LINK_FORBIDDEN_LEAVES` rather than taking the note's
 *      word for it.
 *
 * Plus, once over the whole set: a leaf on the link with no data behind it
 * says so in words, and one whose module is off says something different. A
 * blank card must never be the answer to either.
 *
 * Mutation checks are recorded per assertion below.
 */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { ClinicianView } from "@/components/clinician/clinician-view";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { SHARE_LINK_FORBIDDEN_LEAVES } from "@/lib/validations/clinician-share-link";
import {
  ALL_LEAF_IDS,
  STRUCTURED_LEAF_IDS,
  type ReportLeafId,
} from "@/lib/report-selection/catalogue";
import { selectionFromLeaves } from "@/lib/report-selection/selection";
import type { DoctorReportData } from "@/lib/doctor-report-data";

import {
  DISPOSITIONS,
  emptyReport,
  REFUSED,
  RENDERED,
} from "./helpers/report-leaf-fixtures";

function render(
  report: DoctorReportData,
  leaves: readonly ReportLeafId[],
  unavailableLeaves: readonly ReportLeafId[] = [],
): string {
  const { t } = getServerTranslator("en");
  return renderToStaticMarkup(
    ClinicianView({
      t: (key, vars) => t(key, vars),
      label: "Clinic",
      expiresAt: "2026-03-01T00:00:00.000Z",
      report,
      selection: selectionFromLeaves(leaves),
      unavailableLeaves,
      timeFormat: "AUTO",
      dateFormat: "AUTO",
    }),
  );
}

/**
 * Every leaf that has a card on the page, read off the `data-leaf` attributes.
 *
 * A card can speak for more than one leaf — the medications card carries the
 * drug list and the adherence rate together — so the attribute is a
 * space-separated list and a substring match on `data-leaf="LEAF"` would miss
 * exactly those.
 */
function renderedLeaves(html: string): Set<string> {
  const found = new Set<string>();
  for (const match of html.matchAll(/data-leaf="([^"]*)"/g)) {
    for (const leaf of match[1].split(" ")) {
      if (leaf) found.add(leaf);
    }
  }
  return found;
}

/** The markup of the card speaking for `leaf`, or "" when there is none. */
function cardFor(html: string, leaf: string): string {
  for (const match of html.matchAll(
    /<section data-leaf="([^"]*)"[\s\S]*?<\/section>/g,
  )) {
    if (match[1].split(" ").includes(leaf)) return match[0];
  }
  return "";
}

describe("clinician view — every catalogue leaf has a renderer or a reason", () => {
  it("reads a plausible catalogue", () => {
    // Sanity floor: a degraded import would satisfy every loop below
    // vacuously, which is the failure mode a pair guard dies of.
    expect(STRUCTURED_LEAF_IDS).toHaveLength(24);
    expect(Object.keys(DISPOSITIONS).sort()).toEqual(
      [...STRUCTURED_LEAF_IDS].sort(),
    );
    expect(RENDERED.length).toBeGreaterThan(0);
  });

  it("enforces every refusal where the disposition says it lives", () => {
    // Mutation: change INSURANCE to `rendered` and this fails on the count;
    // remove it from SHARE_LINK_FORBIDDEN_LEAVES and it fails on membership.
    expect(REFUSED).toEqual(["INSURANCE"]);
    for (const leaf of REFUSED) {
      expect(
        (SHARE_LINK_FORBIDDEN_LEAVES as readonly string[]).includes(leaf),
        `${leaf} claims to be refused at share-link creation but is not on ` +
          "SHARE_LINK_FORBIDDEN_LEAVES, so a link can carry it and nothing " +
          "will render it",
      ).toBe(true);
    }
  });

  for (const leaf of RENDERED) {
    const disposition = DISPOSITIONS[leaf];
    if (disposition.kind !== "rendered") continue;

    it(`renders ${leaf} when the link carries it`, () => {
      // Mutation: drop the section's element from `<ClinicianView>` and this
      // goes red for that leaf alone.
      const html = render(
        { ...emptyReport(), ...disposition.data },
        ALL_LEAF_IDS,
      );
      expect(html).toContain(disposition.marker);
    });

    it(`withholds ${leaf} when the link does not carry it`, () => {
      // The payload is IDENTICAL; only the frozen selection changes. Mutation:
      // gate the section on its data rather than on the scope and this goes
      // red while the test above stays green.
      const html = render(
        { ...emptyReport(), ...disposition.data },
        ALL_LEAF_IDS.filter((id) => id !== leaf),
      );
      expect(html).not.toContain(disposition.marker);
      expect(renderedLeaves(html).has(leaf)).toBe(false);
    });
  }
});

describe("clinician view — an absence names itself", () => {
  const EMPTY_COPY = "Included in this link, but nothing is recorded here.";
  const OFF_COPY = "switched off in the account it comes from";

  it("says so for every rendered leaf carried with nothing behind it", () => {
    // One render with everything selected and an empty payload: each card is
    // present and each says why it is blank. Mutation: return null from
    // `LeafSection` on `empty` and every one of these goes red.
    const html = render(emptyReport(), ALL_LEAF_IDS);
    const present = renderedLeaves(html);
    // The one leaf that belongs to a single visit on a single day: on every
    // other day "nothing is recorded" would be said of questions that exist.
    expect(present.has("VISIT_QUESTIONS")).toBe(false);
    for (const leaf of RENDERED) {
      if (leaf === "VISIT_QUESTIONS") continue;
      expect(present.has(leaf), `${leaf} renders no card at all`).toBe(true);
      expect(cardFor(html, leaf), `${leaf} renders a blank card`).toContain(
        EMPTY_COPY,
      );
    }
  });

  it("says something DIFFERENT when the owner's module is off", () => {
    // The distinction the payload cannot carry: shared-and-empty against
    // shared-and-switched-off. Mutation: drop the `unavailable` arm of
    // `LeafSection` and the two collapse into one sentence.
    const html = render(emptyReport(), ALL_LEAF_IDS, ["LAB_RESULTS"]);
    expect(cardFor(html, "LAB_RESULTS")).toContain(OFF_COPY);
    expect(cardFor(html, "LAB_RESULTS")).not.toContain(EMPTY_COPY);
    // And it is not the blanket answer: a leaf whose module is on still gets
    // the empty sentence.
    expect(cardFor(html, "MOOD")).toContain(EMPTY_COPY);
    expect(cardFor(html, "MOOD")).not.toContain(OFF_COPY);
  });

  it("renders nothing at all for a leaf the link never carried", () => {
    // The third state, and the one that must stay silent: no card, no
    // sentence, no acknowledgement that the leaf exists.
    const html = render(emptyReport(), ["WEIGHT"]);
    const present = renderedLeaves(html);
    for (const leaf of STRUCTURED_LEAF_IDS) {
      expect(
        present.has(leaf),
        `${leaf} is announced on a link that withheld it`,
      ).toBe(false);
    }
    expect(html).not.toContain(EMPTY_COPY);
    expect(html).not.toContain(OFF_COPY);
  });
});

describe("clinician view — the machine-format downloads", () => {
  // `data-testid="share-downloads"` had zero references anywhere in the tree:
  // the two buttons a practice actually clicks were unasserted, so the row
  // could have lost a link, pointed at the wrong path, or stopped rendering
  // for a documents-only share without a single test noticing.
  function renderWithToken(token: string, documentOnly = false): string {
    const { t } = getServerTranslator("en");
    return renderToStaticMarkup(
      ClinicianView({
        t: (key, vars) => t(key, vars),
        label: "Clinic",
        expiresAt: "2026-03-01T00:00:00.000Z",
        report: documentOnly ? null : emptyReport(),
        selection: selectionFromLeaves(["WEIGHT"]),
        documentOnly,
        token,
        timeFormat: "AUTO",
        dateFormat: "AUTO",
      }),
    );
  }

  it("offers both formats, scoped to the link's own token", () => {
    const html = renderWithToken("hls_abc");
    expect(html).toContain('data-testid="share-downloads"');
    expect(html).toContain('href="/c/hls_abc/report.pdf"');
    expect(html).toContain('href="/c/hls_abc/fhir"');
    expect(html).toContain("Download as PDF");
    expect(html).toContain("Download as FHIR");
  });

  it("percent-encodes the token into the download hrefs", () => {
    // The token reaches the DOM as a URL segment; it is server-minted hex
    // today, and the encoding is what keeps that from being load-bearing.
    expect(renderWithToken("hls_a/b?c")).toContain(
      'href="/c/hls_a%2Fb%3Fc/report.pdf"',
    );
  });

  it("offers no download on a documents-only link", () => {
    // There is no record behind such a link — both routes answer the same
    // flat 404 — so a button that produced one would be a lie in the markup.
    const html = renderWithToken("hls_abc", true);
    expect(html).not.toContain('data-testid="share-downloads"');
    expect(html).not.toContain("/report.pdf");
    expect(html).not.toContain("/fhir");
  });
});
