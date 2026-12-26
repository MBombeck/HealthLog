import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { BpHomeWeekSection } from "@/components/clinician/bp-home-week-section";
import {
  bpWeekMeanCell,
  bpWeekMedicationLines,
  bpWeekReferenceLine,
} from "@/lib/bp-home-week/report-lines";
import type { DoctorReportData } from "@/lib/doctor-report-data";
import { drawBpHomeWeeks } from "@/lib/doctor-report-pdf/bp-home-week-section";
import type { DoctorReportPdfRenderContext } from "@/lib/doctor-report-pdf/render-context";
import { bpHomeWeekObservations } from "@/lib/fhir/resources/bp-home-week";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import type { ReportLeafId } from "@/lib/report-selection/catalogue";

const table = vi.hoisted(() => vi.fn());
vi.mock("jspdf-autotable", () => ({ default: table, applyPlugin: vi.fn() }));

const { t } = getServerTranslator("en");

type Week = NonNullable<DoctorReportData["bpHomeWeeks"]>[number];
const FULL: Week = {
  startDay: "2027-01-04",
  endDay: "2027-01-10",
  timeZone: "Europe/Berlin",
  status: "completed",
  progress: { countedReadings: 12, plannedReadings: 24 },
  summary: {
    overall: { count: 12, systolic: 125, diastolic: 80 },
    morning: { count: 6, systolic: 128, diastolic: 82 },
    evening: { count: 6, systolic: 123, diastolic: 78 },
    minReadings: 12,
    minPartReadings: 6,
    reference: {
      systolic: 135,
      diastolic: 85,
      citationId: "esh-2021-hbpm-position",
    },
  },
  medications: [
    { name: "Examplopril", dose: "5 mg", taken: 12, planned: 14 },
    { name: "Demotol", dose: null, taken: 2 },
  ],
};
const FEW: Week = {
  ...FULL,
  status: "active",
  progress: { countedReadings: 4, plannedReadings: 24 },
  summary: {
    overall: { count: 4 },
    morning: { count: 2 },
    evening: { count: 2 },
    minReadings: 12,
    minPartReadings: 6,
  },
  medications: [],
};

function html(weeks: Week[], leaves: ReportLeafId[]) {
  return renderToStaticMarkup(
    <BpHomeWeekSection
      t={t}
      report={{ bpHomeWeeks: weeks } as DoctorReportData}
      scope={{
        admits: (leaf) => leaves.includes(leaf),
        unavailable: () => false,
      }}
      fmtCalendarDate={(iso) => iso.slice(0, 10)}
    />,
  );
}
const BP: ReportLeafId[] = ["BLOOD_PRESSURE_SYS", "BLOOD_PRESSURE_DIA"];

describe("the week in the doctor report", () => {
  it("words the cells once for every format", () => {
    expect(bpWeekMeanCell(FULL.summary.overall)).toBe("125/80\u00a0mmHg");
    expect(bpWeekMeanCell(FEW.summary.overall)).toBe("—");
    expect(bpWeekMedicationLines(t, FULL)).toEqual([
      "Examplopril 5 mg, 12 of 14 taken",
      "Demotol, 2 taken",
    ]);
    expect(bpWeekReferenceLine(t, FULL.summary)).toBe(
      "135/85\u00a0mmHg at home corresponds to 140/90\u00a0mmHg at the doctor’s office (ESH 2021)",
    );
    expect(bpWeekReferenceLine(t, FEW.summary)).toBeNull();
  });

  it("shows the means, the count and the medicines on the shared page", () => {
    const page = html([FULL], [...BP, "MEDICATION_LIST"]);
    for (const text of [
      "128/82\u00a0mmHg",
      "123/78\u00a0mmHg",
      "125/80\u00a0mmHg",
    ]) {
      expect(page).toContain(text);
    }
    expect(page).toContain("12 of 24");
    expect(page).toContain("Examplopril 5 mg");
  });

  it("puts the comparison value under the weeks it holds for in the PDF", () => {
    const { reference: _reference, ...summary } = FULL.summary;
    const pregnant: Week = { ...FULL, startDay: "2027-02-01", summary };
    const text = vi.fn();
    drawBpHomeWeeks(
      {
        doc: {
          setFontSize: vi.fn(),
          setFont: vi.fn(),
          setTextColor: vi.fn(),
          text,
          lastAutoTable: { finalY: 60 },
        },
        data: { bpHomeWeeks: [pregnant, FULL, FEW] },
        t,
        margin: 15,
        tableBottomMargin: 20,
        ensureSpace: (y: number) => y,
        fmtCalendarDate: (iso: string) => iso.slice(0, 10),
      } as unknown as DoctorReportPdfRenderContext,
      20,
    );
    const rows = (
      table.mock.calls[0][1].body as Array<Array<string | { content: string }>>
    ).map(([cell]) => (typeof cell === "string" ? cell : cell.content));
    const line =
      "135/85\u00a0mmHg at home corresponds to 140/90\u00a0mmHg at the doctor’s office (ESH 2021)";
    expect(rows.filter((cell) => cell === line)).toHaveLength(1);
    expect(rows.indexOf(line)).toBeGreaterThan(
      rows.findIndex((cell) => cell.startsWith("2027-01-04")),
    );
    expect(rows.indexOf(line)).toBeLessThan(
      rows.findLastIndex((cell) => cell.startsWith("2027-01-04")),
    );
    // Nothing about it stands outside the week's own rows.
    expect(text.mock.calls.map(([words]) => words)).toEqual([
      "Blood pressure week",
    ]);
  });

  it("keeps the medicines back without their leaf, and itself without both halves", () => {
    expect(html([FULL], BP)).not.toContain("Examplopril");
    expect(html([FULL], ["BLOOD_PRESSURE_SYS"])).toBe("");
    expect(html([], BP)).toBe("");
  });

  it("states a count and no mean in FHIR while there are too few readings", () => {
    let id = 0;
    const next = () => `obs-${++id}`;
    const few = bpHomeWeekObservations(
      { bpHomeWeeks: [FEW] } as DoctorReportData,
      next,
    );
    expect(few).toHaveLength(1);
    expect(few[0]).toMatchObject({ status: "preliminary", valueInteger: 4 });
    expect(few[0].component).toBeUndefined();
    const full = bpHomeWeekObservations(
      { bpHomeWeeks: [FULL] } as DoctorReportData,
      next,
    );
    expect(full).toHaveLength(3);
    expect(full.every((o) => o.status === "final")).toBe(true);
  });
});
