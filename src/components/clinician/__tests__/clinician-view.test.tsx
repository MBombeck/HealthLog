/**
 * v1.11.0 — clinician-view presentation.
 *
 * Asserts the load-bearing rendering properties: the fenced wellness card
 * carries the descriptive "not a clinical assessment / not a diagnosis"
 * disclaimer, the provenance header renders, and the view holds no app chrome.
 */
import type React from "react";
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { ClinicianView } from "../clinician-view";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { selectionFromLeaves } from "@/lib/report-selection/selection";
import { ALL_LEAF_IDS } from "@/lib/report-selection/catalogue";
import type { DoctorReportData } from "@/lib/doctor-report-data";
import { computeGlucoseClinicalMetrics } from "@/lib/analytics/glucose-metrics";

function makeReport(
  overrides: Partial<DoctorReportData> = {},
): DoctorReportData {
  return {
    period: {
      days: 30,
      since: "2026-01-01",
      start: "2026-01-01T00:00:00.000Z",
      end: "2026-01-31T00:00:00.000Z",
    },
    patient: {
      name: "tester",
      dateOfBirth: null,
      gender: null,
      heightCm: null,
    },
    practiceName: null,
    measurements: {},
    stats: {
      WEIGHT: { avg: 80, min: 78, max: 82, count: 12, latest: 79 },
    },
    glucoseStats: {},
    glucoseRanges: {},
    glucoseClinical: computeGlucoseClinicalMetrics([], {
      now: new Date("2026-01-31T00:00:00.000Z"),
    }),
    glucoseUnit: "mg/dL",
    bmi: 24.5,
    compliance: {},
    medications: [],
    wellnessScores: [
      {
        type: "RECOVERY_SCORE",
        latest: 72,
        avg: 68,
        min: 50,
        max: 90,
        count: 20,
        latestAt: "2026-01-30T00:00:00.000Z",
      },
    ],
    ...overrides,
  } as DoctorReportData;
}

function render(
  report: DoctorReportData,
  extra?: Partial<
    Pick<
      React.ComponentProps<typeof ClinicianView>,
      | "documents"
      | "token"
      | "locale"
      | "selection"
      | "timeFormat"
      | "dateFormat"
      | "timezone"
    >
  >,
) {
  const { t } = getServerTranslator("en");
  return renderToStaticMarkup(
    <ClinicianView
      t={(k, v) => t(k, v)}
      label="Cardiology clinic"
      expiresAt="2026-03-01T00:00:00.000Z"
      report={report}
      selection={selectionFromLeaves(ALL_LEAF_IDS)}
      timeFormat="AUTO"
      dateFormat="AUTO"
      {...extra}
    />,
  );
}

describe("<ClinicianView>", () => {
  it("says how many entries of an own metric are in another unit", () => {
    const report = makeReport({
      customMetricsOtherUnit: [{ name: "Water", count: 12 }],
    });
    const html = render(report);
    expect(html).toContain("Water");
    expect(html).toContain("12 entries in another unit");
    expect(
      render(report, { selection: selectionFromLeaves(["WEIGHT"]) }),
    ).not.toContain("Water");
  });

  it("says that an ECG result is the device's", () => {
    const html = render(
      makeReport({
        ecg: {
          recordings: [
            {
              recordedAt: "2026-01-20T08:00:00.000Z",
              result: "NOT_DETECTED",
              averageHeartRate: 61,
            },
          ],
          truncation: null,
        } as DoctorReportData["ecg"],
      }),
    );
    expect(html).toContain("Device result: ");
  });

  it("renders selected anamnesis and allergy facts with the PDF vocabulary", () => {
    const html = render(
      makeReport({
        allergies: [
          {
            substance: "Penicillin",
            category: "MEDICATION",
            type: "ALLERGY",
            severity: "SEVERE",
            status: "ACTIVE",
            reaction: "Hives",
            reactionUnreadable: false,
          },
        ],
        anamnesis: {
          conditions: "Hypertension",
          conditionsUnreadable: false,
          smokingStatus: "FORMER",
          alcoholPattern: "OCCASIONAL",
          shiftSchedule: "ROTATING",
          unreadableFacts: [],
        },
      }),
    );
    expect(html).toContain("Medical history");
    expect(html).toContain("Hypertension");
    expect(html).toContain("Former smoker");
    expect(html).toContain("Occasional");
    expect(html).toContain("Rotating shifts");
    expect(html).toContain("Penicillin");
    expect(html).toContain("Hives");
  });

  it("labels absent anamnesis facts without inventing negative values", () => {
    const html = render(
      makeReport({
        anamnesis: {
          conditions: null,
          conditionsUnreadable: false,
          smokingStatus: null,
          alcoholPattern: null,
          shiftSchedule: null,
          unreadableFacts: [],
        },
      }),
    );
    expect(html).toContain("Medical history");
    expect(html.match(/Not recorded/g)).toHaveLength(4);
    expect(html).not.toContain("Never smoker");
    expect(html).not.toContain("No alcohol");
    expect(html).not.toContain("No shift work");
  });

  it("does not render anamnesis carried outside the frozen selection", () => {
    const html = render(
      makeReport({
        anamnesis: {
          conditions: "Must stay private",
          conditionsUnreadable: false,
          smokingStatus: "CURRENT",
          alcoholPattern: "MOST_DAYS",
          shiftSchedule: "FIXED_SHIFT",
          unreadableFacts: [],
        },
      }),
      { selection: selectionFromLeaves(["PULSE"]) },
    );
    expect(html).not.toContain("Medical history");
    expect(html).not.toContain("Must stay private");
    expect(html).not.toContain("Current smoker");
  });

  it("shows the medication effect only beside the medication list", () => {
    const report = makeReport({
      medicationEffects: [
        {
          medicationName: "Named effect drug",
          startsOn: "2026-01-05",
          targets: [
            {
              type: "BLOOD_PRESSURE_SYS",
              effect: {
                present: false,
                reason: "insufficient_after",
                level: 0.95,
                window: null,
                days: {
                  before: 40,
                  after: 3,
                  excludedLowAdherence: 0,
                  excludedNotTaking: 0,
                },
                adherence: {
                  status: "tracked",
                  floorPct: 80,
                  lookbackDays: 14,
                },
                levelChange: null,
                slopeChangePerWeek: null,
                preSlopePerWeek: null,
                fit: null,
                confounders: [],
              },
            },
          ],
        },
      ],
    });
    const leaves = ["MEDICATION_EFFECT", "BLOOD_PRESSURE_SYS"] as const;
    const est = {
      estimate: -5,
      ciLow: -7,
      ciHigh: -3,
      standardError: 1,
      includesZero: false,
    };
    const fitted = makeReport({
      medicationEffects: [
        {
          ...report.medicationEffects![0],
          targets: [
            {
              type: "BLOOD_PRESSURE_SYS",
              effect: {
                ...report.medicationEffects![0].targets[0].effect,
                present: true,
                reason: undefined,
                levelChange: est,
                slopeChangePerWeek: est,
                preSlopePerWeek: est,
                window: {
                  from: "2025-10-07",
                  to: "2026-01-20",
                  endReason: "today",
                },
              },
            },
          ],
        },
      ],
    });
    expect(
      render(fitted, {
        selection: selectionFromLeaves([...leaves, "MEDICATION_LIST"]),
      }),
    ).toContain("This window can reach beyond the report period.");
    expect(
      render(report, {
        selection: selectionFromLeaves([...leaves, "MEDICATION_LIST"]),
      }),
    ).toContain("Named effect drug");
    expect(
      render(report, { selection: selectionFromLeaves([...leaves]) }),
    ).not.toContain("Named effect drug");
  });

  // A value stated by its date stands at noon UTC, the next day from UTC+12
  // on; one with its time falls on its day in the owner's zone.
  it.each([
    ["Pacific/Auckland", "2026-06-08"],
    ["Europe/Berlin", "2026-06-07"],
    ["America/Los_Angeles", "2026-06-07"],
  ])("prints a stated lab and dose day as itself in %s", (timezone, drawn) => {
    const lab = (analyte: string, takenAt: string) => ({
      panel: null,
      analyte,
      value: 5.2,
      valueText: null,
      unit: "mmol/L",
      sourceValue: null,
      referenceLow: null,
      referenceHigh: null,
      catalogReferenceLow: null,
      catalogReferenceHigh: null,
      sourceReferenceText: null,
      referenceOrigin: "catalog" as const,
      referenceDivergesFromCatalog: false,
      takenAt,
      count: 1,
    });
    const since = "2026-06-05T12:00:00.000Z";
    const html = render(
      makeReport({
        labResults: [
          lab("Stated", "2026-06-10T12:00:00.000Z"),
          lab("Old row", "2026-06-03T00:00:00.000Z"),
          lab("Timed", "2026-06-07T20:30:00.000Z"),
        ],
        glp1: {
          medications: [
            {
              name: "Tirzepatide",
              currentDose: { value: 2.5, unit: "mg", since },
              doseHistory: [
                { effectiveFrom: since, value: 2.5, unit: "mg", note: null },
              ],
              lastInjection: null,
              compliance: { taken: 1, total: 1 },
            },
          ],
          weightDeltaKg: null,
          weightStartKg: null,
          weightEndKg: null,
          sideEffects: [],
        },
      }),
      { timezone, dateFormat: "YMD" },
    );
    const days = [...html.matchAll(/2026-06-\d\d/g)].map(([day]) => day);
    expect([...new Set(days)].sort()).toEqual([
      "2026-06-03",
      "2026-06-05",
      drawn,
      "2026-06-10",
    ]);
  });

  it("names both windows when a lab's report and the saved band disagree", () => {
    // Two windows that disagree about the same number, and a card showing one
    // of them is a partial answer. The PDF settles this with a footnote under
    // the table; inline, both fit on the line.
    const html = render(
      makeReport({
        labResults: [
          {
            panel: null,
            analyte: "Potassium",
            value: 5.2,
            valueText: null,
            unit: "mmol/L",
            sourceValue: null,
            referenceLow: 3.9,
            referenceHigh: 5.4,
            catalogReferenceLow: 3.5,
            catalogReferenceHigh: 5,
            sourceReferenceText: null,
            referenceOrigin: "source",
            referenceDivergesFromCatalog: true,
            takenAt: "2026-01-20T09:00:00.000Z",
            count: 1,
          },
        ],
      }),
    );
    expect(html).toContain("Potassium");
    expect(html).toContain("Reference 3.9–5.4");
    expect(html).toContain("saved range 3.5–5");
  });

  it("prints a lab value and its range with every digit it was recorded with", () => {
    // Two decimals at most read a PSA of 0.034 as "0.03" and a TSH window of
    // 0.275 as "0.28": the share page dropped what the lab reported.
    const html = render(
      makeReport({
        labResults: [
          {
            panel: null,
            analyte: "PSA",
            value: 0.034,
            valueText: null,
            unit: "ng/mL",
            sourceValue: null,
            referenceLow: 0.275,
            referenceHigh: 4.2,
            catalogReferenceLow: 0.275,
            catalogReferenceHigh: 4.2,
            sourceReferenceText: null,
            referenceOrigin: "catalog",
            referenceDivergesFromCatalog: false,
            takenAt: "2026-01-20T09:00:00.000Z",
            count: 1,
          },
        ],
      }),
    );
    expect(html).toContain("0.034 ng/mL");
    expect(html).toContain("Reference 0.275–4.2");
  });

  it("keeps the digits of a measurement read below one", () => {
    const html = render(
      makeReport({
        stats: {
          WAIST_TO_HEIGHT: {
            avg: 0.5,
            min: 0.495,
            max: 0.505,
            count: 2,
            latest: 0.505,
          },
        },
      }),
      { selection: selectionFromLeaves(["WAIST_TO_HEIGHT"]) },
    );
    expect(html).toContain("0.505");
    expect(html).toContain("0.495");
  });

  it("notes a screener total answered in an unvalidated translation under its row", () => {
    const stats = {
      SCI_SCORE: { avg: 18, min: 14, max: 22, count: 3, latest: 20 },
      PHQ9_SCORE: { avg: 6, min: 4, max: 8, count: 2, latest: 4 },
    };
    const selection = selectionFromLeaves(["SCI_SCORE", "PHQ9_SCORE"]);
    const marked = render(
      makeReport({ stats, screenerUnvalidatedTranslations: { SCI_SCORE: 2 } }),
      { selection },
    );
    expect(
      marked.split('data-slot="clinician-screener-translation-note"').length -
        1,
    ).toBe(1);
    expect(marked).toContain("2 of 3 results were answered in a translation");
    const plain = render(
      makeReport({ stats, screenerUnvalidatedTranslations: null }),
      { selection },
    );
    expect(plain).not.toContain("clinician-screener-translation-note");
  });

  it("renders the fenced wellness card with the descriptive disclaimer", () => {
    const html = render(makeReport());
    expect(html).toContain("Wellness scores");
    expect(html).toContain("not a clinical assessment");
    expect(html).toContain("not a diagnosis");
    expect(html).toContain("Recovery score");
  });

  it("names each recovery row by its source, never two sources in one row", () => {
    const row = {
      type: "RECOVERY_SCORE",
      avg: 60,
      min: 40,
      max: 80,
      count: 5,
      latestAt: "2026-01-30T00:00:00.000Z",
    };
    const html = render(
      makeReport({
        wellnessScores: [
          { ...row, source: "WHOOP", scaleMax: 100, latest: 81 },
          { ...row, source: "COMPUTED", scaleMax: 100, latest: 64 },
          { ...row, source: "POLAR", scaleMax: 6, latest: 5, avg: 4.2 },
        ],
      }),
    );
    expect(html).toContain("WHOOP Recovery");
    expect(html).toContain("Readiness (HealthLog)");
    expect(html).toContain("Polar Nightly Recharge (1-6)");
    // The generic type name would merge them back into one series.
    expect(html).not.toContain("Recovery score");
  });

  it("renders the provenance header treating values as patient-reported", () => {
    const html = render(makeReport());
    expect(html).toContain("Shared health record");
    expect(html).toContain("patient-reported");
    expect(html).toContain("Cardiology clinic");
  });

  it("renders clinical vitals from the scoped report", () => {
    const html = render(makeReport());
    // The measurement rows are grouped the way the selection panel groups
    // them, so the page reads in the same order as the PDF.
    expect(html).toContain("Body measurements");
    // The measurement-type enum renders as the SAME localised label the rest
    // of the app uses, not the raw enum string and not a second vocabulary.
    //
    // Asserted against element TEXT rather than against the whole markup: each
    // card now carries a `data-leaf` attribute naming the catalogue leaves it
    // speaks for, so the enum constant is legitimately in the document as
    // machine metadata. What must never happen is a reader seeing it.
    expect(html).toContain(">Weight<");
    expect(html).not.toContain(">WEIGHT<");
  });

  it("prints every measurement group with its unit", () => {
    const html = render(
      makeReport({
        stats: {
          WEIGHT: { avg: 80, min: 78, max: 82, count: 12, latest: 79 },
          // Per-night asleep minutes; the report reads them in hours.
          SLEEP_DURATION: {
            avg: 450,
            min: 420,
            max: 480,
            count: 7,
            latest: 450,
          },
        },
      }),
    );
    // One precision per row, the one the PDF prints the row with.
    expect(html).toContain(
      "latest 79.0\u00a0kg (avg 80.0\u00a0kg, range 78.0–82.0\u00a0kg)",
    );
    expect(html).toContain(
      "latest 7.5\u00a0h (avg 7.5\u00a0h, range 7.0–8.0\u00a0h)",
    );
  });

  it("shows glucose in the record owner's unit, never raw mg/dL", () => {
    const html = render(
      makeReport({
        glucoseUnit: "mmol/L",
        stats: {
          BLOOD_GLUCOSE: { avg: 108, min: 90, max: 126, count: 9, latest: 99 },
        },
        glucoseStats: {
          FASTING: { avg: 99, min: 90, max: 108, count: 5, latest: 95 },
        },
      }),
    );
    // 99 mg/dL = 5.5 mmol/L, 108 = 6.0, 90 = 5.0, 126 = 7.0, 95 = 5.3.
    expect(html).toContain(
      "latest 5.5\u00a0mmol/L (avg 6.0\u00a0mmol/L, range 5.0–7.0\u00a0mmol/L)",
    );
    expect(html).toContain(
      "latest 5.3\u00a0mmol/L (avg 5.5\u00a0mmol/L, range 5.0–6.0\u00a0mmol/L)",
    );
    expect(html).not.toContain("mg/dL");
    expect(html).not.toContain("latest 99");
  });

  it("omits the wellness card when there are no scores", () => {
    const html = render(makeReport({ wellnessScores: [] }));
    expect(html).not.toContain("Wellness scores");
  });

  it("carries no app chrome (no nav / coach landmarks)", () => {
    const html = render(makeReport());
    expect(html).not.toContain('data-slot="sidebar"');
    expect(html).not.toContain("coach");
  });

  it("renders no document section when the frozen set is empty", () => {
    const html = render(makeReport(), { documents: [], token: "hls_abc" });
    expect(html).not.toContain("Documents</h2>");
  });

  it("renders Class A inline: image → <img>, PDF → <iframe>, both at the serve route", () => {
    const html = render(makeReport(), {
      token: "hls_tok",
      documents: [
        {
          id: "img-1",
          title: "Skin photo",
          kind: "IMAGING",
          documentDate: "2026-01-10",
          byteSize: 20480,
          mimeType: "image/jpeg",
          servingClass: "inline",
        },
        {
          id: "pdf-1",
          title: "Blood panel",
          kind: "LAB_RESULT",
          documentDate: "2026-01-12",
          byteSize: 51200,
          mimeType: "application/pdf",
          servingClass: "inline",
        },
      ],
    });
    // Section header present.
    expect(html).toContain("Documents");
    // Image → <img> pointed at the token-scoped serve route.
    expect(html).toContain('src="/c/hls_tok/d/img-1"');
    expect(html).toContain("<img");
    // PDF → <iframe> pointed at the same route family.
    expect(html).toContain('src="/c/hls_tok/d/pdf-1"');
    expect(html).toContain("<iframe");
    // Titles render as escaped text.
    expect(html).toContain("Skin photo");
    expect(html).toContain("Blood panel");
  });

  it("renders Class B as a download link with no inline preview frame", () => {
    const html = render(makeReport(), {
      token: "hls_tok",
      documents: [
        {
          id: "doc-b",
          title: "Referral letter",
          kind: "REFERRAL",
          documentDate: null,
          byteSize: 8192,
          mimeType: "application/msword",
          servingClass: "attachment",
        },
      ],
    });
    // A download anchor at the serve route.
    expect(html).toContain('href="/c/hls_tok/d/doc-b"');
    expect(html).toContain("Download");
    // No inline preview for an attachment-class document.
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain('<img src="/c/hls_tok/d/doc-b"');
    expect(html).toContain("Referral letter");
  });

  it("prints the date of birth on its own day west of UTC", () => {
    const html = render(
      makeReport({
        patient: {
          name: "A. Patient",
          // Stored at UTC midnight: 13 May, 20:00 in New York.
          dateOfBirth: "1960-05-14T00:00:00.000Z",
          gender: null,
          heightCm: null,
        },
      }),
      { timezone: "America/New_York", locale: "en" },
    );
    expect(html).toContain("05/14/1960");
    expect(html).not.toContain("05/13/1960");
  });

  it("names a vaccination the catalogue no longer lists in the person's words", () => {
    const html = render(
      makeReport({
        immunizations: [
          {
            id: "dose-1",
            occurredAt: "2026-04-11T00:00:00.000Z",
            antigenSlug: "retired-vaccine",
            vaccineName: "From the old card",
            lotNumber: null,
            lotExpiresOn: null,
            doseNumber: null,
            seriesDoses: null,
            site: null,
            practitionerName: null,
            series: [],
          },
        ],
      }),
    );
    expect(html).toContain("From the old card");
    expect(html).not.toContain("retired-vaccine");
  });

  it("dates a vaccination on its own day west of UTC", () => {
    const html = render(
      makeReport({
        immunizations: [
          {
            // A dose date at UTC midnight: the evening before in New York.
            id: "dose-1",
            occurredAt: "2026-04-11T00:00:00.000Z",
            antigenSlug: null,
            vaccineName: "Influenza",
            lotNumber: null,
            lotExpiresOn: null,
            doseNumber: null,
            seriesDoses: null,
            site: null,
            practitionerName: null,
            series: [],
          },
        ],
      }),
      { timezone: "America/New_York", locale: "en" },
    );
    expect(html).toContain("04/11/2026");
    expect(html).not.toContain("04/10/2026");
  });

  it.each(["America/New_York", "Pacific/Auckland"])(
    "dates a cycle on its own day in %s",
    (timezone) => {
      const html = render(
        makeReport({
          cycle: {
            lastPeriodStart: "2026-01-09",
            recentCycles: [
              { startDate: "2025-12-11", lengthDays: 29, periodLengthDays: 5 },
            ],
            observedCycleCount: 1,
            averageCycleLengthDays: 29,
            cycleLengthVariabilityDays: 1.5,
            averagePeriodLengthDays: 5,
            currentPhase: "LUTEAL",
            pregnancy: null,
          },
        }),
        {
          timezone,
          locale: "en",
          selection: selectionFromLeaves(["CYCLE"]),
        },
      );
      expect(html).toContain("01/09/2026");
      expect(html).toContain("12/11/2025");
    },
  );
});

/**
 * Issue #922 — a share link shows the OWNER's record, so it is spelled the
 * owner's way. The page passed neither the owner's hour cycle nor their date
 * order, while the PDF one route over already read the hour cycle off the
 * owner row — so the same record could carry two different spellings
 * depending on which button the practice pressed.
 */
describe("<ClinicianView> renders in the owner's date order", () => {
  // 2026-03-01: day, month and year are mutually distinguishable, so the
  // assertion reads the ORDER rather than a coincidence of equal fields.
  const CASES = [
    { dateFormat: "DMY" as const, expected: "01.03.2026" },
    { dateFormat: "MDY" as const, expected: "03/01/2026" },
    { dateFormat: "YMD" as const, expected: "2026-03-01" },
  ];

  for (const { dateFormat, expected } of CASES) {
    it(`spells the expiry ${expected} under ${dateFormat}`, () => {
      const { t } = getServerTranslator("en");
      const html = renderToStaticMarkup(
        <ClinicianView
          t={(k, v) => t(k, v)}
          label="Cardiology clinic"
          expiresAt="2026-03-01T12:00:00.000Z"
          report={makeReport()}
          selection={selectionFromLeaves(ALL_LEAF_IDS)}
          timezone="UTC"
          timeFormat="AUTO"
          dateFormat={dateFormat}
        />,
      );
      expect(html).toContain(expected);
    });
  }

  it("follows the viewer locale under AUTO", () => {
    const { t } = getServerTranslator("en");
    const html = renderToStaticMarkup(
      <ClinicianView
        t={(k, v) => t(k, v)}
        label="Cardiology clinic"
        expiresAt="2026-03-01T12:00:00.000Z"
        report={makeReport()}
        selection={selectionFromLeaves(ALL_LEAF_IDS)}
        timezone="UTC"
        timeFormat="AUTO"
        dateFormat="AUTO"
      />,
    );
    expect(html).toContain("03/01/2026");
  });
});
