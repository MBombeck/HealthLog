import autoTable from "jspdf-autotable";
import { describe, expect, it, vi } from "vitest";

vi.mock("jspdf-autotable", () => ({ default: vi.fn(), applyPlugin: vi.fn() }));

import { buildClinicalRecordsNotesSection } from "../clinical-records-notes-section";
import { buildMeasurementsChartsSection } from "../measurements-charts-section";
import type {
  DoctorReportPdfCursorState,
  DoctorReportPdfRenderContext,
} from "../render-context";

/**
 * Headings on the doctor report: a section heading stands over something, and
 * the imaging exams are their own section right after the lab results. The
 * translator echoes the key, so the assertions name headings, not wording.
 */
function render(
  build: (
    context: DoctorReportPdfRenderContext,
    state: DoctorReportPdfCursorState,
  ) => DoctorReportPdfCursorState,
  data: Record<string, unknown>,
): string[] {
  const lines: string[] = [];
  const doc = {
    setFontSize: vi.fn(),
    setFont: vi.fn(),
    setTextColor: vi.fn(),
    setDrawColor: vi.fn(),
    setLineWidth: vi.fn(),
    line: vi.fn(),
    addPage: vi.fn(),
    getNumberOfPages: () => 1,
    splitTextToSize: (s: string) => [s],
    text: (line: string) => {
      lines.push(line);
    },
    lastAutoTable: { finalY: 40 },
    internal: { pageSize: { getWidth: () => 210, getHeight: () => 297 } },
  };
  const context = {
    doc,
    data: { measurements: {}, stats: {}, compliance: {}, ...data },
    t: (key: string) => key,
    num: (value: number) => String(value),
    percent: (value: number) => `${value}%`,
    fmtDate: (iso: string) => iso.slice(0, 10),
    fmtCalendarDate: (iso: string) => iso.slice(0, 10),
    dateTime: (at: Date) => at.toISOString(),
    dateShort: (iso: string) => iso.slice(0, 10),
    includeCharts: true,
    margin: 15,
    pageWidth: 210,
    contentMaxY: 280,
    tableBottomMargin: 20,
    ensureSpace: (current: number) => current,
    unitFor: () => "",
    vitalGroups: [],
  } as unknown as DoctorReportPdfRenderContext;
  build(context, { y: 20 } as unknown as DoctorReportPdfCursorState);
  return lines;
}

const exam = {
  performedAt: "2026-03-02T12:00:00.000Z",
  modality: "MRI",
  side: "LEFT",
  bodyPart: "Knee",
  facility: null,
  requestingDoctor: null,
  conclusion: null,
};

describe("doctor report headings", () => {
  it("draws no vital-signs heading when there is nothing under it", () => {
    // Only imaging selected: no readings, no BMI, no glucose.
    const lines = render(buildMeasurementsChartsSection, { bmi: null });
    expect(lines).not.toContain("doctorReport.vitalsTitle");
  });

  it("draws the vital-signs heading once over what it heads", () => {
    const lines = render(buildMeasurementsChartsSection, { bmi: 24 });
    expect(
      lines.filter((line) => line === "doctorReport.vitalsTitle"),
    ).toHaveLength(1);
    expect(lines.indexOf("doctorReport.vitalsTitle")).toBeLessThan(
      lines.indexOf("doctorReport.bmiTitle"),
    );
  });

  it("puts the imaging exams right after the lab results, before the conditions", () => {
    const lines = render(buildClinicalRecordsNotesSection, {
      labResults: [
        {
          analyte: "Hemoglobin",
          value: 14,
          unit: "g/dL",
          referenceLow: null,
          referenceHigh: null,
          takenAt: "2026-03-01T12:00:00.000Z",
        },
      ],
      illnessEpisodes: [
        {
          label: "Sprain",
          type: "INJURY",
          lifecycle: "RESOLVED",
          onsetAt: "2026-02-01T09:00:00.000Z",
          resolvedAt: null,
          bodySite: null,
          laterality: null,
        },
      ],
      imagingExams: [exam],
    });
    const labs = lines.indexOf("doctorReport.labsTitle");
    const imaging = lines.indexOf("doctorReport.imagingTitle");
    const illness = lines.indexOf("doctorReport.illnessTitle");
    expect(labs).toBeGreaterThanOrEqual(0);
    expect(imaging).toBeGreaterThan(labs);
    expect(illness).toBeGreaterThan(imaging);
  });
});

describe("the ECG table", () => {
  it("says in its column that the device found the result", () => {
    render(buildClinicalRecordsNotesSection, {
      ecg: {
        recordings: [
          {
            recordedAt: "2026-03-01T12:00:00.000Z",
            result: "NOT_DETECTED",
            averageHeartRate: 61,
          },
        ],
        truncation: null,
      },
    });
    const [, table] = vi.mocked(autoTable).mock.lastCall!;
    expect(table.head).toEqual([
      [
        "insights.ecg.meta.recorded",
        "insights.ecg.meta.deviceResult",
        "insights.ecg.meta.averageHeartRate",
      ],
    ]);
  });
});

describe("own metrics logged in another unit", () => {
  it("are counted under the table, also when no figure is left", () => {
    const lines = render(buildClinicalRecordsNotesSection, {
      customMetricsOtherUnit: [{ name: "Water", count: 12 }],
    });
    expect(lines).toContain("customMetrics.sectionTitle");
    expect(lines).toContain("Water: doctorReport.otherUnitEntries");
  });
});
