import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { I18nProvider } from "@/lib/i18n/context";
import type {
  ExtractedFactDto,
  InboundDocumentDetailDto,
} from "@/lib/validations/inbound-documents";

import { DocumentFactsSection, FactRow } from "../document-facts-review";

/**
 * The staged-facts block's honest states, pinned by static render:
 *
 *   - a document with PENDING facts shows the review action (the control the
 *     detail view never had — its absence forced a re-upload through Labs);
 *   - a lab-filed, already-read document with nothing staged offers the
 *     stored-text extract (recovery for a skipped automatic run);
 *   - a delegate inside somebody else's record sees neither (staging and
 *     confirming write to the owner's record);
 *   - a fully confirmed document renders nothing — the surface stays calm.
 */

function render(node: React.ReactNode) {
  const queryClient = new QueryClient();
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <I18nProvider initialLocale="en">{node}</I18nProvider>
    </QueryClientProvider>,
  );
}

function fact(overrides: Partial<ExtractedFactDto> = {}): ExtractedFactDto {
  return {
    id: "fact-1",
    factType: "OBSERVATION",
    status: "PENDING",
    confidence: 0.95,
    needsReview: false,
    data: {
      label: "Hemoglobin",
      code: null,
      codeSystem: null,
      value: 13.9,
      valueText: null,
      unit: "g/dL",
      referenceLow: 12,
      referenceHigh: 16,
      referenceText: "12-16",
      effectiveDate: "2026-08-01",
    },
    provenance: {
      sourceText: "Hemoglobin 13.9 g/dL",
      anchored: true,
      sourceOffset: 10,
      page: 0,
      confidence: 0.95,
    },
    committedRecordId: null,
    committedRecordType: null,
    ...overrides,
  };
}

function doc(
  overrides: Partial<InboundDocumentDetailDto> = {},
): InboundDocumentDetailDto {
  return {
    id: "doc-1",
    kind: "LAB_RESULT",
    title: "Blood panel",
    filename: "panel.pdf",
    mimeType: "application/pdf",
    byteSize: 1000,
    status: "EXTRACTED",
    providerType: "anthropic",
    reportDate: "2026-08-01",
    documentDate: null,
    errorReason: null,
    factCount: 1,
    pendingCount: 1,
    conditionLinks: [],
    encounterLinks: [],
    vaccinationLinks: [],
    servingClass: "inline",
    hasContentIndex: true,
    contentIndexSource: "vision",
    lastIndexAttemptAt: null,
    lastIndexOutcome: null,
    hasThumbnail: false,
    aiRun: null,
    sourceSystem: null,
    sourceId: null,
    sourceUrl: null,
    createdAt: "2026-08-01T10:00:00.000Z",
    updatedAt: "2026-08-01T10:00:00.000Z",
    facts: [fact()],
    summary: null,
    summaryGeneratedAt: null,
    summaryState: "NONE",
    extractionIncomplete: false,
    aiFailures: [],
    ...overrides,
  };
}

const baseProps = {
  canManage: true,
  aiEnabled: true,
  labsModuleEnabled: true,
};

describe("<DocumentFactsSection>", () => {
  it("shows the review action for a lab document with pending facts", () => {
    const html = render(<DocumentFactsSection doc={doc()} {...baseProps} />);
    expect(html).toContain('data-slot="document-facts-review-open"');
    expect(html).toContain("Review extracted value");
  });

  it("says the review may not be the whole document when the extraction was cut", () => {
    const cut = render(
      <DocumentFactsSection
        doc={doc({ extractionIncomplete: true })}
        {...baseProps}
      />,
    );
    expect(cut).toContain('data-slot="document-facts-incomplete"');
    expect(cut).toContain("could not be read in full");
    const whole = render(<DocumentFactsSection doc={doc()} {...baseProps} />);
    expect(whole).not.toContain('data-slot="document-facts-incomplete"');
  });

  it("offers the stored-text extract for a read lab document with nothing staged", () => {
    const html = render(
      <DocumentFactsSection
        doc={doc({ status: "STORED", facts: [], factCount: 0 })}
        {...baseProps}
      />,
    );
    expect(html).toContain('data-slot="document-facts-extract"');
    expect(html).toContain("Extract lab results");
    // Honest about the mechanism: stored text, review-first, no auto-save.
    expect(html).toContain("nothing is saved automatically");
    // No background read is running, so no run line takes the hint's place.
    expect(html).not.toContain("document-facts-extract-run-phase");
  });

  it("withdraws the extract offer once facts were approved", () => {
    const html = render(
      <DocumentFactsSection
        doc={doc({
          facts: [fact({ status: "APPROVED", committedRecordId: "lab-1" })],
        })}
        {...baseProps}
      />,
    );
    expect(html).not.toContain('data-slot="document-facts-extract"');
    expect(html).not.toContain('data-slot="document-facts-review-open"');
  });

  it("renders nothing for a delegate inside somebody else's record", () => {
    const html = render(
      <DocumentFactsSection doc={doc()} {...baseProps} canManage={false} />,
    );
    expect(html).toBe("");
  });

  it("offers the read without AI beside the AI extract", () => {
    const html = render(
      <DocumentFactsSection
        doc={doc({ status: "STORED", facts: [], factCount: 0 })}
        {...baseProps}
      />,
    );
    expect(html).toContain('data-slot="document-facts-read-locally"');
    expect(html).toContain("Read values without AI");
  });

  it("offers the read without AI with AI off, and only that one", () => {
    const html = render(
      <DocumentFactsSection
        doc={doc({ status: "STORED", facts: [], factCount: 0 })}
        {...baseProps}
        aiEnabled={false}
      />,
    );
    expect(html).toContain('data-slot="document-facts-read-locally"');
    expect(html).not.toContain('data-slot="document-facts-extract"');
  });

  it("offers the AI read over values read by rule, and not over the AI's own", () => {
    const byRule = render(
      <DocumentFactsSection
        doc={doc({ providerType: "local-parser" })}
        {...baseProps}
      />,
    );
    expect(byRule).toContain('data-slot="document-facts-review-open"');
    expect(byRule).toContain('data-slot="document-facts-extract"');
    expect(byRule).not.toContain('data-slot="document-facts-read-locally"');
    const byAi = render(<DocumentFactsSection doc={doc()} {...baseProps} />);
    expect(byAi).not.toContain('data-slot="document-facts-extract"');
  });

  it("renders nothing for an unread non-lab document", () => {
    const html = render(
      <DocumentFactsSection
        doc={doc({ kind: "DOCTOR_REPORT", facts: [], factCount: 0 })}
        {...baseProps}
      />,
    );
    expect(html).toBe("");
  });
});

describe("<FactRow>", () => {
  // A confident lab value the last save refused (here a ratio printed without
  // a unit) gets the same edit control as a low-confidence one: it is the only
  // way to add the unit and finish the review.
  const unitless = fact({
    data: {
      label: "Ratio",
      code: null,
      codeSystem: null,
      value: 4.2,
      valueText: null,
      unit: null,
      referenceLow: null,
      referenceHigh: 5,
      referenceText: "<5.0",
      effectiveDate: "2026-08-01",
    },
    provenance: {
      sourceText: "Ratio 4.2 <5.0",
      anchored: true,
      sourceOffset: 10,
      page: 0,
      confidence: 0.95,
    },
  });

  const rowProps = {
    documentId: "doc-1",
    checked: true,
    onCheckedChange: () => {},
    chosenBiomarkerId: null,
    onChooseBiomarker: () => {},
    markers: { index: null, failed: false },
  };

  it("offers the edit control on a confident row whose save was refused", () => {
    const html = render(
      <FactRow
        {...rowProps}
        fact={unitless}
        failure="observation.unitRequired"
      />,
    );
    expect(html).toContain('data-slot="document-fact-verify-open"');
    expect(html).toContain("A numeric value needs a unit");
  });

  it("shows the distinct-name action for a colliding qualitative fact", () => {
    const html = render(
      <FactRow {...rowProps} fact={fact()} failure="observation.nameTaken" />,
    );
    expect(html).toContain("distinct name");
    expect(html).toContain('data-slot="document-fact-verify-open"');
  });

  it("says that the value is missing when it is", () => {
    const html = render(
      <FactRow
        {...rowProps}
        fact={unitless}
        failure="observation.valueRequired"
      />,
    );
    expect(html).toContain("Enter a value.");
  });

  it("lets a value move when its name fits another biomarker as well", () => {
    const marker = (name: string) => ({
      id: name,
      name,
      unit: "",
      lowerBound: null,
      upperBound: null,
      panel: null,
      analyteKey: null,
      unitChangedAt: null,
      units: [],
      hidden: false,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    const html = (name: string, other: string) =>
      render(
        <FactRow
          {...rowProps}
          markers={{
            index: { markers: [name, other].map(marker), aliases: [] },
            failed: false,
          }}
          fact={{
            ...unitless,
            data: { ...unitless.data, label: name },
            biomarkerId: name,
            matchKind: "name",
            suggestions: [],
          }}
          failure={null}
        />,
      );
    const choice = 'data-slot="document-fact-marker-choice"';
    expect(html("pH", "pH (urine)")).toContain(choice);
    expect(html("Kreatinin", "Urinkreatinin")).toContain(choice);
    expect(html("pH", "Phosphate")).not.toContain(choice);
  });

  it("leaves a confident row without a refusal free of the edit control", () => {
    const html = render(<FactRow {...rowProps} fact={fact()} failure={null} />);
    expect(html).not.toContain('data-slot="document-fact-verify-open"');
  });
});
