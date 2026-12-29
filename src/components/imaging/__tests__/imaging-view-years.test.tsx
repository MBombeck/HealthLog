/**
 * The imaging list groups its exams by calendar year, newest year first,
 * each year under its own heading, cut from the served order. The payload
 * stays a flat list; only the page groups it.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import type { ImagingExamDTO } from "@/lib/imaging/shared";

const state = vi.hoisted(() => ({ exams: [] as unknown[] }));

vi.mock("../use-imaging", () => ({
  useImagingExams: () => ({
    data: { exams: state.exams },
    isLoading: false,
    isError: false,
    error: null,
    refetch: () => {},
  }),
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { modules: {} } }),
}));
vi.mock("@/hooks/use-record-capabilities", () => ({
  useRecordCapabilities: () => ({
    canWriteDomain: () => true,
    canManageDomain: () => true,
  }),
}));
vi.mock("../imaging-sheet", () => ({ ImagingSheet: () => null }));

import { I18nProvider } from "@/lib/i18n/context";
import {
  groupExamsByYear,
  ImagingView,
  presentModalities,
} from "../imaging-view";

function exam(id: string, day: string): ImagingExamDTO {
  return {
    id,
    modality: "MRI",
    performedAt: `${day}T12:00:00.000Z`,
    side: null,
    bodyPart: null,
    facility: null,
    requestingDoctor: null,
    conclusion: null,
    documents: [],
    createdAt: `${day}T12:00:00.000Z`,
    updatedAt: `${day}T12:00:00.000Z`,
  };
}

// The route's order: performedAt desc.
const SERVED = [
  exam("a", "2026-09-14"),
  exam("b", "2026-01-02"),
  exam("c", "2025-12-31"),
  exam("d", "2023-06-01"),
  exam("e", "2023-01-01"),
];

function render(): string {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <ImagingView />
    </I18nProvider>,
  );
}

describe("imaging list grouped by year", () => {
  it("renders exams from three years under three year headings, newest first", () => {
    state.exams = SERVED;
    const html = render();
    // Each group is a <section data-year> whose <h2> names the year and
    // counts its exams; its rows follow in the served order.
    const groups = html
      .split('data-slot="imaging-group"')
      .slice(1)
      .map((chunk) => ({
        year: /data-year="(\d{4})"/.exec(chunk)?.[1],
        heading: /<h2[^>]*>(.*?)<\/h2>/
          .exec(chunk)?.[1]
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim(),
        rows: [...chunk.matchAll(/data-exam-id="([^"]+)"/g)].map((m) => m[1]),
      }));
    expect(groups).toEqual([
      { year: "2026", heading: "2026 2", rows: ["a", "b"] },
      { year: "2025", heading: "2025 1", rows: ["c"] },
      { year: "2023", heading: "2023 2", rows: ["d", "e"] },
    ]);
  });

  it("shows the one add row and no year heading when there is no exam", () => {
    state.exams = [];
    const html = render();
    expect(html).not.toContain('data-slot="imaging-group"');
    expect(html).not.toContain("<h2");
    expect(html).toContain('data-empty="true"');
  });

  it("cuts the year from the stored calendar day", () => {
    // Year boundaries follow the stored day, not the reader's zone.
    expect(
      groupExamsByYear([exam("x", "2024-12-31"), exam("y", "2024-01-01")]).map(
        (g) => [g.year, g.exams.map((e) => e.id)],
      ),
    ).toEqual([["2024", ["x", "y"]]]);
  });

  it("offers the modality filter only when the exams use more than one", () => {
    state.exams = SERVED;
    expect(render()).not.toContain('data-slot="filter-bar"');

    state.exams = [
      { ...exam("a", "2026-09-14"), modality: "CT" },
      exam("b", "2026-01-02"),
      { ...exam("c", "2025-12-31"), modality: "CT" },
    ];
    const html = render();
    expect(html).toContain('data-slot="filter-bar"');
    expect(html).toContain('aria-label="Type"');
    // Every exam shows while no modality is picked.
    expect([...html.matchAll(/data-exam-id="([^"]+)"/g)].length).toBe(3);
  });

  it("lists the modalities in use in the form's order", () => {
    expect(
      presentModalities([
        { ...exam("a", "2026-01-01"), modality: "ULTRASOUND" },
        exam("b", "2026-01-01"),
        { ...exam("c", "2026-01-01"), modality: "ULTRASOUND" },
      ]),
    ).toEqual(["MRI", "ULTRASOUND"]);
  });
});
