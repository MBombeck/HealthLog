import { beforeEach, describe, expect, it, vi } from "vitest";

const tables = vi.hoisted(
  () => [] as Array<{ head: string[][]; body: string[][] }>,
);
vi.mock("jspdf-autotable", () => ({
  default: (_doc: unknown, options: { head: string[][]; body: string[][] }) =>
    tables.push(options),
  applyPlugin: vi.fn(),
}));

import { getServerTranslator } from "@/lib/i18n/server-translator";
import type { DoctorReportData } from "@/lib/doctor-report-data";

import { buildMedicationMoodWellnessSection } from "../medication-mood-wellness-section";
import type {
  DoctorReportPdfCursorState,
  DoctorReportPdfRenderContext,
} from "../render-context";

/**
 * The side effects a person noted, in the report's PDF: what was noted, when
 * and how strong it felt, per medication. No count and no sentence that ties
 * an entry to the medication.
 */
function render(
  medicationSideEffects: DoctorReportData["medicationSideEffects"],
  locale: "en" | "de" = "en",
  glp1?: DoctorReportData["glp1"],
): string[] {
  const lines: string[] = [];
  const doc = {
    setFontSize: vi.fn(),
    setFont: vi.fn(),
    setTextColor: vi.fn(),
    getNumberOfPages: () => 1,
    splitTextToSize: (s: string) => [s],
    text: (line: string) => lines.push(line),
    lastAutoTable: { finalY: 40 },
  };
  const context = {
    doc,
    data: { medications: [], compliance: {}, medicationSideEffects, glp1 },
    t: getServerTranslator(locale).t,
    num: String,
    fmtDate: (iso: string) => iso.slice(0, 10),
    dateTime: (date: Date) => date.toISOString().slice(0, 16),
    margin: 15,
    pageWidth: 210,
    tableBottomMargin: 20,
    ensureSpace: (current: number) => current,
  } as unknown as DoctorReportPdfRenderContext;
  buildMedicationMoodWellnessSection(context, {
    y: 20,
  } as DoctorReportPdfCursorState);
  return lines;
}

const SECTION: NonNullable<DoctorReportData["medicationSideEffects"]> = {
  medications: [
    {
      id: "m1",
      name: "Ramipril",
      entries: [
        {
          occurredAt: "2026-05-14T18:30:00.000Z",
          entry: "OTHER",
          severity: 2,
          note: "Dry mouth",
          noteUnreadable: false,
        },
        {
          occurredAt: "2026-05-10T08:00:00.000Z",
          entry: "NAUSEA",
          severity: 5,
          note: null,
          noteUnreadable: false,
        },
      ],
    },
    {
      id: "m2",
      name: "Old tablet",
      entries: [
        {
          occurredAt: "2026-05-12T08:00:00.000Z",
          entry: "SKIN_REACTION",
          severity: 1,
          note: null,
          noteUnreadable: true,
        },
      ],
    },
  ],
  truncation: null,
};

describe("side effects in the PDF", () => {
  beforeEach(() => {
    tables.length = 0;
  });

  it("prints one row per entry with the medication, the time, the name, the severity and the note", () => {
    const lines = render(SECTION);
    expect(lines).toEqual(["Side effects per medication"]);
    expect(tables).toHaveLength(1);
    expect(tables[0]!.head).toEqual([
      ["Medication", "Date", "Side effect", "Severity", "Note"],
    ]);
    expect(tables[0]!.body).toEqual([
      ["Ramipril", "2026-05-14T18:30", "Other", "Moderate", "Dry mouth"],
      ["Ramipril", "2026-05-10T08:00", "Nausea", "Very severe", ""],
      [
        "Old tablet",
        "2026-05-12T08:00",
        "Skin reaction",
        "Mild",
        "Stored value could not be read",
      ],
    ]);
  });

  it("prints it in the report's language", () => {
    expect(render(SECTION, "de")).toEqual(["Nebenwirkungen je Medikament"]);
    expect(tables[0]!.body[0]!.slice(2, 4)).toEqual(["Sonstiges", "Mittel"]);
  });

  it("names a cut", () => {
    expect(
      render({ ...SECTION, truncation: { total: 203, included: 200 } }),
    ).toContain("The newest 200 of 203.");
  });

  it.each([
    [
      "en",
      "Side effects per medication",
      "Side effects tagged in mood entries",
    ],
    [
      "de",
      "Nebenwirkungen je Medikament",
      "Nebenwirkungen in Stimmungseinträgen",
    ],
  ] as const)(
    "names the mood entries over the GLP-1 tally, which does not read this log (%s)",
    (locale, log, tally) => {
      const lines = render(SECTION, locale, {
        medications: [],
        weightDeltaKg: null,
        weightStartKg: null,
        weightEndKg: null,
        sideEffects: [{ tag: "nausea", count: 1 }],
      });
      expect(lines).toContain(log);
      expect(lines).toContain(tally);
    },
  );

  it("draws nothing without an entry", () => {
    expect(render(null)).toEqual([]);
    expect(render(undefined)).toEqual([]);
    expect(tables).toEqual([]);
  });
});
