import { describe, it, expect } from "vitest";
import {
  buildDoctorReportPdfDocument,
  renderDoctorReportPdfBytes,
  DOCTOR_REPORT_VITAL_GROUPS,
} from "../doctor-report-pdf-core";
import { measurementTypeEnum } from "../validations/measurement";
import { MEASUREMENT_TYPE_LABEL_KEYS } from "../measurements/type-label-keys";
import type { DoctorReportData } from "../doctor-report-data";
import { computeGlucoseClinicalMetrics } from "@/lib/analytics/glucose-metrics";
import { getServerTranslator } from "../i18n/server-translator";
import { reportMeasurementLabelKey } from "../report-selection/catalogue";
import { readPdfText } from "@/lib/documents/pdfjs";

function extractText(bytes: Uint8Array): Promise<string> {
  return readPdfText(bytes);
}

const FIXED_NOW = new Date("2026-05-03T12:00:00.000Z");

function makeData(overrides?: Partial<DoctorReportData>): DoctorReportData {
  return {
    period: {
      days: 90,
      since: "2026-02-02T00:00:00.000Z",
      start: "2026-02-02T00:00:00.000Z",
      end: "2026-05-03T12:00:00.000Z",
    },
    patient: {
      name: "testuser",
      dateOfBirth: "1985-06-15T00:00:00.000Z",
      gender: "MALE",
      heightCm: 182,
    },
    practiceName: null,
    measurements: {
      WEIGHT: [
        { value: 80, measuredAt: "2026-02-10T08:00:00.000Z" },
        { value: 79.5, measuredAt: "2026-04-30T08:00:00.000Z" },
      ],
    },
    stats: {
      WEIGHT: { avg: 79.75, min: 79.5, max: 80, count: 2, latest: 79.5 },
      BLOOD_PRESSURE_SYS: {
        avg: 122,
        min: 118,
        max: 128,
        count: 5,
        latest: 120,
      },
      BLOOD_PRESSURE_DIA: {
        avg: 78,
        min: 72,
        max: 82,
        count: 5,
        latest: 78,
      },
      PULSE: { avg: 65, min: 58, max: 72, count: 5, latest: 64 },
    },
    glucoseStats: {
      FASTING: { avg: 92, min: 85, max: 100, count: 4, latest: 90 },
    },
    glucoseRanges: { FASTING: { min: 70, max: 99 } },
    glucoseClinical: computeGlucoseClinicalMetrics([], { now: FIXED_NOW }),
    glucoseUnit: "mg/dL",
    bmi: 24.1,
    compliance: {
      "med-ramipril": {
        name: "Ramipril",
        total: 90,
        taken: 85,
        skipped: 3,
        missed: 2,
      },
    },
    medications: [
      {
        id: "med-ramipril",
        name: "Ramipril",
        dose: "5mg",
        schedules: [
          { windowStart: "08:00", windowEnd: "09:00", label: "Morning" },
        ],
      },
    ],
    mood: {
      avg: 3.6,
      min: 2,
      max: 5,
      count: 30,
      distribution: { 1: 0, 2: 3, 3: 9, 4: 14, 5: 4 },
    },
    ...overrides,
  };
}

describe("renderDoctorReportPdfBytes", () => {
  it("returns a Uint8Array starting with the %PDF- header", () => {
    const { t } = getServerTranslator("de");
    const bytes = renderDoctorReportPdfBytes(makeData(), {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t,
      locale: "de",
      now: FIXED_NOW,
    });
    expect(bytes).toBeInstanceOf(Uint8Array);
    const header = String.fromCharCode(...bytes.slice(0, 5));
    expect(header).toBe("%PDF-");
  });

  it("produces a non-trivial document (> 1 KB)", () => {
    const { t } = getServerTranslator("de");
    const bytes = renderDoctorReportPdfBytes(makeData(), {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t,
      locale: "de",
      now: FIXED_NOW,
    });
    expect(bytes.byteLength).toBeGreaterThan(1024);
  });

  it("is structurally deterministic for the same input + fixed timestamp", () => {
    // jsPDF embeds a per-invocation file-id in the trailer (random UUID-like
    // hex). The visible content is fully determined by the inputs, so we
    // assert byte-length equality + identical content sections instead of a
    // strict bytewise compare.
    const { t } = getServerTranslator("de");
    const a = renderDoctorReportPdfBytes(makeData(), {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t,
      locale: "de",
      now: FIXED_NOW,
    });
    const b = renderDoctorReportPdfBytes(makeData(), {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t,
      locale: "de",
      now: FIXED_NOW,
    });
    expect(a.byteLength).toBe(b.byteLength);
    // Compare the first 95% of the document — file-id and trailer differ.
    const cmp = Math.floor(a.byteLength * 0.95);
    expect(
      Buffer.from(a.slice(0, cmp)).equals(Buffer.from(b.slice(0, cmp))),
    ).toBe(true);
  });

  it("renders both DE and EN locales without errors", () => {
    const de = renderDoctorReportPdfBytes(makeData(), {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("de").t,
      locale: "de",
      now: FIXED_NOW,
    });
    const en = renderDoctorReportPdfBytes(makeData(), {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("en").t,
      locale: "en",
      now: FIXED_NOW,
    });
    expect(de.byteLength).toBeGreaterThan(1024);
    expect(en.byteLength).toBeGreaterThan(1024);
  });

  it("handles empty stats / no mood without throwing", () => {
    const empty = makeData({
      stats: {},
      glucoseStats: {},
      glucoseRanges: {},
      compliance: {},
      mood: null,
      bmi: null,
    });
    const bytes = renderDoctorReportPdfBytes(empty, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("de").t,
      locale: "de",
      now: FIXED_NOW,
    });
    const header = String.fromCharCode(...bytes.slice(0, 5));
    expect(header).toBe("%PDF-");
  });

  it("renders a sleep vitals row (minutes → hours) when sleep stats exist", async () => {
    // SLEEP_DURATION stats are per-night asleep totals in MINUTES; the vitals
    // table renders them in hours. 420 min → 7 h, 450 min avg → 7.5 h.
    const data = makeData({
      stats: {
        ...makeData().stats,
        SLEEP_DURATION: {
          avg: 450,
          min: 390,
          max: 510,
          count: 7,
          latest: 420,
        },
      },
    });
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("en").t,
      locale: "en",
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    // The sleep label and the hours-converted value both appear in the table.
    // `num` renders one fixed fraction digit: 420 min → 7.0 h, 450 min → 7.5 h.
    expect(text).toContain("Sleep");
    expect(text).toContain("7.0 h");
    expect(text).toContain("7.5 h");
    // The raw minute value must NOT leak into the table.
    expect(text).not.toContain("420 h");
    expect(text).not.toContain("450 h");
  });

  it("prints the raw glucose row in the owner's unit, like the glucose panel", async () => {
    // The measurement table used to take BLOOD_GLUCOSE's canonical unit and
    // number, so an mmol/L account read "99.0 mg/dL" two lines above its own
    // context rows in mmol/L.
    const data = makeData({
      glucoseUnit: "mmol/L",
      stats: {
        ...makeData().stats,
        BLOOD_GLUCOSE: { avg: 108, min: 90, max: 126, count: 9, latest: 99 },
      },
    });
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("en").t,
      locale: "en",
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    expect(text).toContain("5.5 mmol/L");
    expect(text).toContain("6.0 mmol/L");
    expect(text).not.toContain("mg/dL");
  });

  it("marks a screener total answered in an unvalidated translation and says how many", async () => {
    const data = makeData({
      stats: {
        ...makeData().stats,
        SCI_SCORE: { avg: 18, min: 14, max: 22, count: 3, latest: 20 },
        PHQ9_SCORE: { avg: 6, min: 4, max: 8, count: 2, latest: 4 },
      },
      screenerUnvalidatedTranslations: { SCI_SCORE: 2 },
    });
    const { t } = getServerTranslator("en");
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t,
      locale: "en",
      now: FIXED_NOW,
    });
    const text = (await extractText(bytes)).replace(/\s+/g, " ");
    const sci = t(reportMeasurementLabelKey("SCI_SCORE"));
    expect(text).toContain(`${sci} *`);
    expect(text).toContain("2 of 3 results were answered in a translation");
    // The PHQ-9 row, all answered in validated wording, carries no mark.
    const phq = t(reportMeasurementLabelKey("PHQ9_SCORE"));
    expect(text).not.toContain(`${phq} *`);
  });

  it("prints no translation note when every total was answered in validated wording", async () => {
    const bytes = renderDoctorReportPdfBytes(
      makeData({ screenerUnvalidatedTranslations: null }),
      {
        timeFormat: "AUTO",
        dateFormat: "AUTO",
        t: getServerTranslator("en").t,
        locale: "en",
        now: FIXED_NOW,
      },
    );
    const text = (await extractText(bytes)).replace(/\s+/g, " ");
    expect(text).not.toContain("not been scientifically validated");
  });

  it("omits the sleep vitals row when there are no sleep stats", async () => {
    const bytes = renderDoctorReportPdfBytes(makeData(), {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("en").t,
      locale: "en",
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    expect(text).not.toContain("Sleep duration");
  });
});

describe("buildDoctorReportPdfDocument", () => {
  it("returns a jsPDF doc with at least one page", () => {
    const doc = buildDoctorReportPdfDocument(makeData(), {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("de").t,
      locale: "de",
      now: FIXED_NOW,
    });
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(1);
  });
});

// ── GLP-1 weight summary ── the change reads as a phrase ("von 92,0 kg auf
// 86,0 kg"), never as an arrow or its ASCII stand-in.
describe("doctor-report GLP-1 weight summary", () => {
  it("renders the weight change as a from-to phrase", async () => {
    const data = makeData({
      glp1: {
        weightStartKg: 92,
        weightEndKg: 86,
        weightDeltaKg: -6,
        medications: [],
        sideEffects: [],
      } as unknown as DoctorReportData["glp1"],
    });
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("de").t,
      locale: "de",
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    expect(text).toMatch(/von 92[.,]0 kg auf 86[.,]0 kg/);
    expect(text).not.toContain("->");
    expect(text).not.toMatch(/kg → /);
  });
});

// ── chart time axis ── the sparkline must anchor the trend in real time so a
// reader can tell whether the curve spans a week or a year.
describe("doctor-report sparkline time axis", () => {
  it("prints the series start and end dates under the chart", async () => {
    const data = makeData({
      measurements: {
        WEIGHT: [
          { value: 82, measuredAt: "2026-02-05T08:00:00.000Z" },
          { value: 81, measuredAt: "2026-03-10T08:00:00.000Z" },
          { value: 79.5, measuredAt: "2026-04-28T08:00:00.000Z" },
        ],
      },
    });
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("de").t,
      locale: "de",
      includeCharts: true,
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    // dd.mm short labels (Berlin tz). First + last sample dates.
    expect(text).toContain("05.02.");
    expect(text).toContain("28.04.");
  });
});

// ── page-break discipline ── a long table must not orphan its heading or
// collide with the footer; the renderer paginates without throwing.
describe("doctor-report pagination", () => {
  it("paginates a long compliance table across pages without throwing", () => {
    const compliance: DoctorReportData["compliance"] = {};
    for (let i = 0; i < 60; i++) {
      compliance[`med-${i}`] = {
        name: `Medication ${i}`,
        total: 90,
        taken: 80,
        skipped: 5,
        missed: 5,
      };
    }
    const doc = buildDoctorReportPdfDocument(makeData({ compliance }), {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("de").t,
      locale: "de",
      now: FIXED_NOW,
    });
    expect(doc.getNumberOfPages()).toBeGreaterThan(1);
  });
});

// Audit 2026-05-07, finding C-9: server-side PDF used a
// stale type map and silently dropped body composition while the browser
// PDF rendered them. These tests pin the contract.
describe("doctor-report-pdf-core type-map coverage", () => {
  it("puts body composition in the body group", () => {
    const body = DOCTOR_REPORT_VITAL_GROUPS.find(
      (g) => g.labelKey === "reportSelection.groupBody",
    )!;
    expect(body.types).toContain("TOTAL_BODY_WATER");
    expect(body.types).toContain("BONE_MASS");
  });

  it("provides a label key for every type it can render", () => {
    for (const group of DOCTOR_REPORT_VITAL_GROUPS) {
      for (const type of group.types) {
        expect(MEASUREMENT_TYPE_LABEL_KEYS[type], type).toBeTruthy();
      }
    }
  });

  it("renders only types from the canonical measurement enum", () => {
    const enumSet = new Set<string>(measurementTypeEnum.options);
    for (const group of DOCTOR_REPORT_VITAL_GROUPS) {
      for (const type of group.types) {
        expect(enumSet.has(type), `${type} not in measurementTypeEnum`).toBe(
          true,
        );
      }
    }
  });

  it("renders body composition rows with their German labels in the document text", async () => {
    const data = makeData({
      stats: {
        WEIGHT: { avg: 80, min: 79, max: 81, count: 5, latest: 80 },
        TOTAL_BODY_WATER: {
          avg: 42,
          min: 40,
          max: 44,
          count: 5,
          latest: 42,
        },
        BONE_MASS: { avg: 3.2, min: 3.1, max: 3.3, count: 5, latest: 3.2 },
      },
    });
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("de").t,
      locale: "de",
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    expect(text).toContain("Gesamtkörperwasser");
    expect(text).toContain("Knochenmasse");
    expect(text).toContain("42,0");
    expect(text).toContain("3,2");
  });

  it("renders an OXYGEN_SATURATION row with the SpO2 label when stats are supplied", async () => {
    const data = makeData({
      stats: {
        WEIGHT: { avg: 80, min: 79, max: 81, count: 5, latest: 80 },
        OXYGEN_SATURATION: {
          avg: 97.4,
          min: 95,
          max: 99,
          count: 12,
          latest: 98,
        },
      },
    });
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("de").t,
      locale: "de",
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    expect(text).toContain("Sauerstoffsättigung");
    expect(text).toContain("97,4");
    expect(text).toContain("%");
  });

  // ── v1.4.15 ── practice name on cover page.

  it("renders the practice name on the cover when supplied (DE)", async () => {
    const data = makeData({ practiceName: "Praxis Dr. Müller" });
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("de").t,
      locale: "de",
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    expect(text).toContain("Praxis Dr. Müller");
    expect(text).toContain("Praxis:");
  });

  it("renders the practice name on the cover when supplied (EN)", async () => {
    const data = makeData({ practiceName: "Family Practice Smith & Co." });
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("en").t,
      locale: "en",
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    expect(text).toContain("Family Practice Smith & Co.");
    expect(text).toContain("Practice:");
  });

  it("omits the practice line when practiceName is null", async () => {
    const data = makeData({ practiceName: null });
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("de").t,
      locale: "de",
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    // Cover should NOT carry the "Praxis:" label when no name is set.
    expect(text).not.toContain("Praxis:");
  });

  it("includes the explicit period start AND end on the cover page", async () => {
    const data = makeData({
      period: {
        days: 89,
        since: "2026-02-01T00:00:00.000Z",
        start: "2026-02-01T00:00:00.000Z",
        end: "2026-04-30T00:00:00.000Z",
      },
    });
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("de").t,
      locale: "de",
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    // German formatting: dd.mm.yyyy. Berlin tz on these UTC midnight
    // boundaries shifts the date by one day forward (CET = UTC+1).
    expect(text).toContain("01.02.2026");
    expect(text).toContain("30.04.2026");
  });

  it("renders body composition rows in English when locale is en", async () => {
    const data = makeData({
      stats: {
        WEIGHT: { avg: 80, min: 79, max: 81, count: 5, latest: 80 },
        TOTAL_BODY_WATER: { avg: 42, min: 40, max: 44, count: 5, latest: 42 },
        BONE_MASS: { avg: 3.2, min: 3.1, max: 3.3, count: 5, latest: 3.2 },
        OXYGEN_SATURATION: {
          avg: 97.4,
          min: 95,
          max: 99,
          count: 12,
          latest: 98,
        },
      },
    });
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("en").t,
      locale: "en",
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    expect(text).toContain("Total body water");
    expect(text).toContain("Bone mass");
    expect(text).toContain("Oxygen saturation");
  });
});

// ── clinical glucose panel ── the server-computed TIR / GMI / eA1C panel must
// render in the PDF whenever glucose readings exist, and stay absent otherwise.
describe("doctor-report clinical glucose panel", () => {
  function denseReadings(): { measuredAt: Date; mgdl: number }[] {
    const out: { measuredAt: Date; mgdl: number }[] = [];
    for (let d = 0; d < 60; d += 1) {
      for (let h = 0; h < 24; h += 1) {
        out.push({
          measuredAt: new Date(
            FIXED_NOW.getTime() - d * 86_400_000 - h * 3_600_000,
          ),
          mgdl: 110 + ((d + h) % 7) * 8,
        });
      }
    }
    return out;
  }

  it("renders the clinical panel title + TIR/GMI rows when readings exist", async () => {
    const data = makeData({
      glucoseClinical: computeGlucoseClinicalMetrics(denseReadings(), {
        now: FIXED_NOW,
        windowDays: 90,
      }),
    });
    expect(data.glucoseClinical.readingCount).toBeGreaterThan(0);
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("en").t,
      locale: "en",
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    expect(text).toContain("Glucose overview (clinical)");
    expect(text).toContain("Time in range");
    expect(text).toContain("Glucose Management Indicator");
  });

  it("labels the time-in-range bands in the owner's glucose unit", async () => {
    // The band labels used to read "Low (< 70 mg/dL)" in a report whose
    // values were all in mmol/L.
    const data = makeData({
      glucoseUnit: "mmol/L",
      glucoseClinical: computeGlucoseClinicalMetrics(denseReadings(), {
        now: FIXED_NOW,
        windowDays: 90,
      }),
    });
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("de").t,
      locale: "de",
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    expect(text).toContain("Zeit im Zielbereich (3,9–10,0 mmol/L)");
    expect(text).toContain("Sehr niedrig (< 3,0 mmol/L)");
    expect(text).toContain("Sehr hoch (> 13,9 mmol/L)");
    expect(text).not.toMatch(/mg\/dl/i);
  });

  it("omits the clinical panel when there are no glucose readings", async () => {
    const data = makeData(); // empty (zero-reading) glucose panel
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("en").t,
      locale: "en",
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    expect(text).not.toContain("Glucose overview (clinical)");
  });
});

// v1.18.1 — illness / condition episodes section. Retrospective + factual:
// label, type, course, onset, resolved. Present only when the aggregator
// populated `illnessEpisodes` (module on + episode in window).
describe("doctor-report recorded precision", () => {
  function lab(
    over: Partial<NonNullable<DoctorReportData["labResults"]>[number]>,
  ): NonNullable<DoctorReportData["labResults"]>[number] {
    return {
      panel: null,
      analyte: "PSA",
      value: 0.034,
      valueText: null,
      unit: "ng/mL",
      sourceValue: null,
      referenceLow: null,
      referenceHigh: 4,
      catalogReferenceLow: null,
      catalogReferenceHigh: 4,
      sourceReferenceText: null,
      referenceOrigin: "catalog",
      referenceDivergesFromCatalog: false,
      takenAt: "2026-04-20T08:00:00.000Z",
      count: 1,
      ...over,
    };
  }

  async function render(
    data: DoctorReportData,
    userTz?: string,
  ): Promise<string> {
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: userTz ? "YMD" : "AUTO",
      t: getServerTranslator("en").t,
      locale: "en",
      now: FIXED_NOW,
      userTz,
    });
    return extractText(bytes);
  }

  // A value stated by its date stands at noon UTC, the next day from UTC+12
  // on; one with its time falls on its day in the report's zone.
  it.each([
    ["Pacific/Auckland", "2026-06-08"],
    ["Europe/Berlin", "2026-06-07"],
    ["America/Los_Angeles", "2026-06-07"],
  ])(
    "prints a stated lab and dose day as itself in %s",
    async (zone, drawn) => {
      const text = await render(
        makeData({
          labResults: [
            lab({ takenAt: "2026-06-10T12:00:00.000Z" }),
            lab({ analyte: "Old row", takenAt: "2026-06-03T00:00:00.000Z" }),
            lab({ analyte: "Timed", takenAt: "2026-06-07T20:30:00.000Z" }),
          ],
          glp1: {
            medications: [
              {
                name: "Tirzepatide",
                currentDose: {
                  value: 2.5,
                  unit: "mg",
                  since: "2026-06-05T12:00:00.000Z",
                },
                doseHistory: [
                  {
                    effectiveFrom: "2026-06-05T12:00:00.000Z",
                    value: 2.5,
                    unit: "mg",
                    note: null,
                  },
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
        zone,
      );
      const days = [...text.matchAll(/2026-06-\d\d/g)].map(([day]) => day);
      expect([...new Set(days)].sort()).toEqual([
        "2026-06-03",
        "2026-06-05",
        drawn,
        "2026-06-10",
      ]);
    },
  );

  it("prints a lab value and its range with the digits they were recorded with", async () => {
    const text = await render(
      makeData({
        labResults: [
          lab({}),
          lab({
            analyte: "TSH",
            value: 2.345,
            unit: "mIU/L",
            referenceLow: 0.27,
            referenceHigh: 4.2,
            catalogReferenceLow: 0.27,
            catalogReferenceHigh: 4.2,
          }),
        ],
      }),
    );
    // A one-decimal report printed these as "0.0 ng/mL" and "0.3–4.2".
    expect(text).toContain("0.034 ng/mL");
    expect(text).toContain("2.345 mIU/L");
    expect(text).toContain("0.27–4.2");
  });

  it("prints a converted lab value with the precision its report printed", async () => {
    const text = await render(
      makeData({
        labResults: [
          lab({
            analyte: "Cholesterol",
            value: 5.2 * 38.67,
            unit: "mg/dL",
            sourceValue: 5.2,
            referenceLow: null,
            referenceHigh: 5 * 38.67,
            catalogReferenceHigh: null,
            referenceOrigin: "source",
          }),
        ],
      }),
    );
    expect(text).toContain("201 mg/dL");
    expect(text).toContain("≤ 193");
  });

  it("keeps the digits of a measurement read below one", async () => {
    const text = await render(
      makeData({
        stats: {
          WAIST_TO_HEIGHT: {
            avg: 0.525,
            min: 0.52,
            max: 0.53,
            count: 2,
            latest: 0.53,
          },
        },
      }),
    );
    // The fixed single decimal printed every one of these as "0.5".
    expect(text).toContain("0.53");
    expect(text).toContain("0.52");
  });
});

describe("doctor-report illness section", () => {
  it("prints the conditions table with label, type, and dates", async () => {
    const data = makeData({
      illnessEpisodes: [
        {
          label: "Erkältung",
          type: "INFECTION",
          lifecycle: "ACUTE",
          onsetAt: "2026-04-01T00:00:00.000Z",
          resolvedAt: "2026-04-10T00:00:00.000Z",
        },
      ],
    });
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("en").t,
      locale: "en",
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    expect(text).toContain("Illness episodes");
    expect(text).toContain("Erkältung");
  });

  it("marks an ongoing (unresolved) episode rather than a blank cell", async () => {
    const data = makeData({
      illnessEpisodes: [
        {
          label: "Heuschnupfen",
          type: "ALLERGY",
          lifecycle: "RECURRING",
          onsetAt: "2026-04-01T00:00:00.000Z",
          resolvedAt: null,
        },
      ],
    });
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("en").t,
      locale: "en",
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    expect(text).toContain("Heuschnupfen");
    expect(text).toContain("Ongoing");
  });

  it("omits the section entirely when there are no episodes", async () => {
    const bytes = renderDoctorReportPdfBytes(makeData(), {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("en").t,
      locale: "en",
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    expect(text).not.toContain("Illness episodes");
  });
});

// v1.39.1 — the surgical history. Lifetime reference data like the
// immunization record: every procedure that happened, with its date, what was
// done (the visit's reason), where, and what came of it. Present only when the
// SURGICAL_HISTORY leaf was admitted and at least one procedure exists.
//
// Mutation checks (each run, each seen red):
//   - drop the section's `if` block from the renderer → "prints the surgical
//     history table" goes red;
//   - print `bodySite` without the side → "names the side beside the site"
//     goes red.
describe("doctor-report surgical history section", () => {
  const PROCEDURES: NonNullable<DoctorReportData["surgicalHistory"]> = [
    {
      occurredAt: "2011-03-14T09:00:00.000Z",
      procedure: "Meniscus repair",
      bodySite: "Knee",
      laterality: "LEFT",
      outcome: "Full recovery after physiotherapy",
      practitionerName: "Sample clinic",
    },
    {
      occurredAt: "2019-07-02T09:00:00.000Z",
      procedure: null,
      bodySite: null,
      laterality: null,
      outcome: null,
      practitionerName: null,
    },
  ];

  it("prints the surgical history table with procedure, site and outcome", async () => {
    const bytes = renderDoctorReportPdfBytes(
      makeData({ surgicalHistory: PROCEDURES }),
      {
        timeFormat: "AUTO",
        dateFormat: "AUTO",
        t: getServerTranslator("en").t,
        locale: "en",
        now: FIXED_NOW,
      },
    );
    const text = await extractText(bytes);
    expect(text).toContain("Surgical history");
    expect(text).toContain("Meniscus repair");
    expect(text).toContain("Full recovery after physiotherapy");
  });

  it("names the side beside the site", async () => {
    const bytes = renderDoctorReportPdfBytes(
      makeData({ surgicalHistory: PROCEDURES }),
      {
        timeFormat: "AUTO",
        dateFormat: "AUTO",
        t: getServerTranslator("de").t,
        locale: "de",
        now: FIXED_NOW,
      },
    );
    const text = await extractText(bytes);
    expect(text).toContain("Operationen und Eingriffe");
    expect(text).toMatch(/Knee \(Links\)/);
  });

  it("omits the section when there is no procedure", async () => {
    const bytes = renderDoctorReportPdfBytes(makeData(), {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("en").t,
      locale: "en",
      now: FIXED_NOW,
    });
    const text = await extractText(bytes);
    expect(text).not.toContain("Surgical history");
  });
});

// The open questions of the visit the report is made for: on the first page,
// between the person's details and the summary, behind the emergency sheet
// when there is one.
//
// Mutation checks (each run, each seen red): draw them after the summary, and
// draw them before the header, in `header-profile-section.ts`.
describe("doctor-report questions for the visit", () => {
  const options = {
    timeFormat: "AUTO" as const,
    dateFormat: "AUTO" as const,
    t: getServerTranslator("en").t,
    locale: "en" as const,
    now: FIXED_NOW,
  };
  const visitQuestions: DoctorReportData["visitQuestions"] = [
    {
      day: "2026-05-12",
      occurredAt: "2026-05-12T07:30:00.000Z",
      kind: "SPECIALIST",
      practitionerName: "Sample clinic",
      questions: ["Can I travel by plane?", "Is a new blood test needed?"],
    },
  ];
  const print = (data: DoctorReportData) =>
    extractText(renderDoctorReportPdfBytes(data, options));

  it("opens the report with them, before the summary", async () => {
    const text = await print(makeData({ visitQuestions }));
    const order = [
      "testuser",
      "Questions for the visit",
      "Sample clinic",
      "Can I travel by plane?",
      "Is a new blood test needed?",
      getServerTranslator("en").t("doctorReport.summaryTitle"),
    ].map((needle) => text.indexOf(needle));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("keeps every line of fifty long questions on a page", async () => {
    const many = Array.from(
      { length: 50 },
      (_, i) => `Question ${i} ${"word ".repeat(95)}end${i}.`,
    );
    const doc = buildDoctorReportPdfDocument(
      makeData({
        visitQuestions: [{ ...visitQuestions![0], questions: many }],
      }),
      options,
    );
    const text = await extractText(new Uint8Array(doc.output("arraybuffer")));
    expect(doc.getNumberOfPages()).toBeGreaterThan(5);
    for (const i of [0, 24, 49]) expect(text).toContain(`end${i}.`);
  });

  it("draws no heading without an open question", async () => {
    for (const none of [null, undefined, []]) {
      const text = await print(makeData({ visitQuestions: none }));
      expect(text).not.toContain("Questions for the visit");
    }
  });
});

// v1.39.2 — the body site on conditions. A column of its own, present only
// when at least one condition in the window names a site, so a report without
// any keeps the table it always had.
//
// Mutation checks (each run, each seen red):
//   - drop the site cell from the row → "prints the site with its side" goes
//     red;
//   - show the column unconditionally → "keeps the old table" goes red.
describe("doctor-report condition body site", () => {
  const CONDITIONS: NonNullable<DoctorReportData["illnessEpisodes"]> = [
    {
      label: "Meniscus tear",
      type: "INJURY",
      lifecycle: "ACUTE",
      onsetAt: "2026-05-01T00:00:00.000Z",
      resolvedAt: null,
      bodySite: "Knee",
      laterality: "LEFT",
    },
    {
      label: "Head cold",
      type: "INFECTION",
      lifecycle: "ACUTE",
      onsetAt: "2026-05-10T00:00:00.000Z",
      resolvedAt: "2026-05-14T00:00:00.000Z",
      bodySite: null,
      laterality: null,
    },
  ];
  const render = (
    illnessEpisodes: NonNullable<DoctorReportData["illnessEpisodes"]>,
    locale: "en" | "de",
  ) =>
    extractText(
      renderDoctorReportPdfBytes(makeData({ illnessEpisodes }), {
        timeFormat: "AUTO",
        dateFormat: "AUTO",
        t: getServerTranslator(locale).t,
        locale,
        now: FIXED_NOW,
      }),
    );

  it("prints the site with its side in the report's language", async () => {
    const text = await render(CONDITIONS, "de");
    expect(text).toContain("Körperstelle");
    expect(text).toMatch(/Knee \(Links\)/);
  });

  it("keeps the old table when no condition names a site", async () => {
    const text = await render([CONDITIONS[1]], "en");
    expect(text).toContain("Head cold");
    expect(text).not.toContain("Body site");
  });
});

// ── emergency first page ── the Notfalldaten sheet owns page one, but only
// when the aggregator populated `data.emergency` (the EMERGENCY leaf admitted
// AND the profile holds something). A null payload — which is exactly what the
// aggregator returns when the leaf is NOT admitted — withholds the page.
describe("doctor-report emergency first page", () => {
  const EMERGENCY: NonNullable<DoctorReportData["emergency"]> = {
    fields: [
      "BLOOD_TYPE",
      "IMPLANTS",
      "CONTACTS",
      "ADVANCE_DIRECTIVE",
      "ORGAN_DONOR",
    ],
    name: null,
    bloodType: "O_NEG",
    allergies: null,
    conditions: null,
    medications: null,
    pregnancy: null,
    implants: null,
    contacts: "ICE contact on the recorded number",
    advanceDirective: "EXISTS",
    organDonor: "YES",
    note: null,
    dateOfBirth: null,
    asOf: "2026-05-03",
  };

  it("prints the emergency sheet on page one when emergency data is present", async () => {
    const { t } = getServerTranslator("en");
    const data = makeData({ emergency: EMERGENCY });
    const options = {
      t,
      locale: "en" as const,
      now: FIXED_NOW,
      timeFormat: "AUTO" as const,
      dateFormat: "AUTO" as const,
    };
    const text = await extractText(renderDoctorReportPdfBytes(data, options));
    expect(text).toContain("Emergency information");
    expect(text).toContain("O negative");
    expect(text).toContain("ICE contact on the recorded number");
    // The baseline report is two pages; the emergency sheet plus its page break
    // add exactly one.
    expect(buildDoctorReportPdfDocument(data, options).getNumberOfPages()).toBe(
      3,
    );
  });

  it("withholds the emergency page when the leaf was not admitted (payload null)", async () => {
    const { t } = getServerTranslator("en");
    const data = makeData({ emergency: null });
    const options = {
      t,
      locale: "en" as const,
      now: FIXED_NOW,
      timeFormat: "AUTO" as const,
      dateFormat: "AUTO" as const,
    };
    const text = await extractText(renderDoctorReportPdfBytes(data, options));
    expect(text).not.toContain("Emergency information");
    // No emergency page, no extra page break: back to the two-page baseline.
    expect(buildDoctorReportPdfDocument(data, options).getNumberOfPages()).toBe(
      2,
    );
  });
});

describe("extracted doctor-report section boundaries", () => {
  it("header/profile prints the resolved name and renders insurance identity", async () => {
    const data = makeData({
      patient: {
        ...makeData().patient,
        name: "Ada Lovelace",
        insurerName: "Example Health",
      },
    });
    const bytes = renderDoctorReportPdfBytes(data, {
      timeFormat: "AUTO",
      dateFormat: "AUTO",
      t: getServerTranslator("en").t,
      locale: "en",
      now: FIXED_NOW,
      insuranceNumber: "A123456789",
    });
    const text = await extractText(bytes);
    expect(text).toContain("Ada Lovelace");
    expect(text).toContain("Example Health");
    expect(text).toContain("A123456789");
  });

  it("header/profile writes the number in its country's form", async () => {
    const options = {
      timeFormat: "AUTO" as const,
      dateFormat: "AUTO" as const,
      t: getServerTranslator("en").t,
      locale: "en" as const,
      now: FIXED_NOW,
    };
    const austrian = await extractText(
      renderDoctorReportPdfBytes(makeData(), {
        ...options,
        insuranceNumber: "1237010180",
        insuranceNumberCountry: "AT",
        insuranceGroupNumber: "GRP 0042",
      }),
    );
    expect(austrian).toContain("1237 010180");
    // A group number belongs to a US plan only.
    expect(austrian).not.toContain("Group no.");

    const american = await extractText(
      renderDoctorReportPdfBytes(makeData(), {
        ...options,
        insuranceNumber: "W123456",
        insuranceNumberCountry: "US",
        insuranceGroupNumber: "GRP 0042",
      }),
    );
    expect(american).toContain("W123456");
    expect(american).toContain("Group no.: GRP 0042");
  });

  it("measurements/charts keeps the table but omits chart drawing when disabled", async () => {
    const { t } = getServerTranslator("en");
    const text = await extractText(
      renderDoctorReportPdfBytes(makeData(), {
        timeFormat: "AUTO",
        dateFormat: "AUTO",
        t,
        locale: "en",
        now: FIXED_NOW,
        includeCharts: false,
      }),
    );
    expect(text).toContain(t("doctorReport.vitalsTitle"));
    expect(text).not.toContain(t("doctorReport.chartsTitle"));
  });

  it("medications/mood/wellness omits empty optional sections", async () => {
    const { t } = getServerTranslator("en");
    const text = await extractText(
      renderDoctorReportPdfBytes(
        makeData({
          compliance: {},
          mood: null,
          wellnessScores: [],
          cycle: null,
        }),
        {
          timeFormat: "AUTO",
          dateFormat: "AUTO",
          t,
          locale: "en",
          now: FIXED_NOW,
        },
      ),
    );
    expect(text).not.toContain(t("doctorReport.complianceTitle"));
    expect(text).not.toContain(t("doctorReport.moodTitle"));
    expect(text).not.toContain(t("doctorReport.wellnessTitle"));
    expect(text).not.toContain(t("doctorReport.cycleTitle"));
  });

  it("footer is drawn once on every dynamically added page", async () => {
    const compliance: DoctorReportData["compliance"] = {};
    for (let i = 0; i < 60; i += 1) {
      compliance[`med-${i}`] = {
        name: `Medication ${i}`,
        total: 90,
        taken: 80,
        skipped: 5,
        missed: 5,
      };
    }
    const { t } = getServerTranslator("en");
    const data = makeData({ compliance });
    const options = {
      t,
      locale: "en" as const,
      now: FIXED_NOW,
      timeFormat: "AUTO" as const,
      dateFormat: "AUTO" as const,
    };
    const doc = buildDoctorReportPdfDocument(data, options);
    const text = await extractText(renderDoctorReportPdfBytes(data, options));
    const footerCount =
      text.split(t("doctorReport.footerDisclaimer1")).length - 1;

    expect(doc.getNumberOfPages()).toBeGreaterThan(1);
    expect(footerCount).toBe(doc.getNumberOfPages());
  });

  it("prints no adult blood-pressure class for a record under 18", async () => {
    const { t } = getServerTranslator("en");
    const text = await extractText(
      renderDoctorReportPdfBytes(makeData({ adultReferences: false }), {
        t,
        locale: "en",
        now: FIXED_NOW,
        timeFormat: "AUTO",
        dateFormat: "AUTO",
      }),
    );
    expect(text).not.toContain(t("doctorReport.bpClassificationTitle"));
    // The readings themselves stay.
    expect(text).toContain("122");
  });

  it("preserves the baseline section order and exact page count", async () => {
    const { t } = getServerTranslator("en");
    const data = makeData();
    const options = {
      t,
      locale: "en" as const,
      now: FIXED_NOW,
      timeFormat: "AUTO" as const,
      dateFormat: "AUTO" as const,
    };
    const text = await extractText(renderDoctorReportPdfBytes(data, options));
    const orderedHeadings = [
      t("doctorReport.title"),
      t("doctorReport.summaryTitle"),
      t("doctorReport.vitalsTitle"),
      t("doctorReport.chartsTitle"),
      t("doctorReport.bpClassificationTitle"),
      t("doctorReport.bmiTitle"),
      t("doctorReport.glucoseClassificationTitle"),
      t("doctorReport.complianceTitle"),
      t("doctorReport.moodTitle"),
    ];
    let previous = -1;
    for (const heading of orderedHeadings) {
      const index = text.indexOf(heading, previous + 1);
      expect(index, `missing heading: ${heading}`).toBeGreaterThan(previous);
      previous = index;
    }
    expect(buildDoctorReportPdfDocument(data, options).getNumberOfPages()).toBe(
      2,
    );
  });
});

/**
 * Issue #922 — the report is the artefact a person hands to someone else, so
 * it has to be spelled the way they read dates. `dateFormat` used to default
 * to AUTO in the render options, and the share-link route that had already
 * learned to pass the owner's HOUR CYCLE still let the field order fall to
 * the locale. Same fixed instant, three preferences, three orders.
 */
describe("doctor report — the user's date order", () => {
  // `period.end` is 2026-05-03: day, month and year are all distinguishable
  // from one another, so the assertion reads the ORDER and not a coincidence.
  const CASES = [
    { dateFormat: "DMY" as const, expected: "03.05.2026" },
    { dateFormat: "MDY" as const, expected: "05/03/2026" },
    { dateFormat: "YMD" as const, expected: "2026-05-03" },
  ];

  for (const { dateFormat, expected } of CASES) {
    it(`renders the report period as ${expected} under ${dateFormat}`, async () => {
      const { t } = getServerTranslator("en");
      const text = await extractText(
        renderDoctorReportPdfBytes(makeData(), {
          t,
          locale: "en",
          now: FIXED_NOW,
          userTz: "UTC",
          timeFormat: "AUTO",
          dateFormat,
        }),
      );
      expect(text).toContain(expected);
    });
  }

  it("follows the locale under AUTO", async () => {
    const { t } = getServerTranslator("en");
    const text = await extractText(
      renderDoctorReportPdfBytes(makeData(), {
        t,
        locale: "en",
        now: FIXED_NOW,
        userTz: "UTC",
        timeFormat: "AUTO",
        dateFormat: "AUTO",
      }),
    );
    expect(text).toContain("05/03/2026");
  });

  it("prints the date of birth on its own day west of UTC", async () => {
    const { t } = getServerTranslator("en");
    const text = await extractText(
      renderDoctorReportPdfBytes(
        makeData({
          patient: {
            ...makeData().patient,
            // Stored at UTC midnight: 13 May, 20:00 in New York.
            dateOfBirth: "1960-05-14T00:00:00.000Z",
          },
        }),
        {
          t,
          locale: "en",
          now: FIXED_NOW,
          userTz: "America/New_York",
          timeFormat: "AUTO",
          dateFormat: "AUTO",
        },
      ),
    );
    expect(text).toContain("05/14/1960");
    expect(text).not.toContain("05/13/1960");
  });

  it("dates a vaccination on its own day west of UTC", async () => {
    const { t } = getServerTranslator("en");
    const text = await extractText(
      renderDoctorReportPdfBytes(
        makeData({
          immunizations: [
            {
              // A dose date at UTC midnight: 10 April, 20:00 in New York.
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
        {
          t,
          locale: "en",
          now: FIXED_NOW,
          userTz: "America/New_York",
          timeFormat: "AUTO",
          dateFormat: "AUTO",
        },
      ),
    );
    expect(text).toContain("04/11/2026");
    expect(text).not.toContain("04/10/2026");
  });
});

// ── script coverage ── the report is read in every shipped locale and carries
// free text the user typed in any script. Each string below has to come back
// out of the PDF's text layer exactly as it went in: a glyph the font lacks
// draws as a box and extracts as nothing, or as the wrong character.
describe("doctor-report script coverage", () => {
  const POLISH = "Łódź, źdźbło, ężą";
  const KOREAN = "혈압 측정";
  const RUSSIAN = "Давление крови";

  function withMedicationNames(names: string[]): DoctorReportData {
    const compliance: DoctorReportData["compliance"] = {};
    names.forEach((name, i) => {
      compliance[`med-${i}`] = {
        name,
        total: 30,
        taken: 28,
        skipped: 1,
        missed: 1,
      };
    });
    return makeData({ compliance });
  }

  async function render(
    locale: "en" | "pl" | "ko",
    data: DoctorReportData,
  ): Promise<string> {
    const { t } = getServerTranslator(locale);
    return extractText(
      renderDoctorReportPdfBytes(data, {
        t,
        locale,
        now: FIXED_NOW,
        timeFormat: "AUTO",
        dateFormat: "AUTO",
      }),
    );
  }

  it("round-trips Polish, Russian and Korean free text in an English report", async () => {
    const text = await render(
      "en",
      withMedicationNames([POLISH, RUSSIAN, KOREAN]),
    );
    expect(text).toContain(POLISH);
    expect(text).toContain(RUSSIAN);
    expect(text).toContain(KOREAN);
  });

  it("prints the Polish report's own wording with its diacritics", async () => {
    const { t } = getServerTranslator("pl");
    const text = await render("pl", withMedicationNames([POLISH]));
    expect(text).toContain(t("doctorReport.title"));
    expect(text).toContain(POLISH);
  });

  it("prints the Korean report's own wording", async () => {
    const { t } = getServerTranslator("ko");
    const text = await render("ko", withMedicationNames([KOREAN, RUSSIAN]));
    expect(text).toContain(t("doctorReport.title"));
    expect(text).toContain(KOREAN);
    expect(text).toContain(RUSSIAN);
  });

  it("draws arrows and superscripts as themselves", async () => {
    const text = await render(
      "en",
      withMedicationNames(["Dose ↑ 10 mg → 20 mg ↓", "kg/m² ≤ 25 × 2"]),
    );
    expect(text).toContain("Dose ↑ 10 mg → 20 mg ↓");
    expect(text).toContain("kg/m² ≤ 25 × 2");
  });
});

describe("a per cent in the report", () => {
  const glucoseClinical = computeGlucoseClinicalMetrics(
    Array.from({ length: 30 }, (_, i) => ({
      measuredAt: new Date(FIXED_NOW.getTime() - i * 12 * 60 * 60 * 1000),
      mgdl: 90 + (i % 5) * 30,
    })),
    { now: FIXED_NOW },
  );
  const textIn = async (locale: "de" | "en" | "tr") =>
    extractText(
      renderDoctorReportPdfBytes(makeData({ glucoseClinical }), {
        timeFormat: "AUTO",
        dateFormat: "AUTO",
        t: getServerTranslator(locale).t,
        locale,
        now: FIXED_NOW,
      }),
    );

  it("carries the sign in front in Turkish, in the tables too", async () => {
    const text = await textIn("tr");
    // Adherence 85 of 90, a mood score never chosen, the glucose panel.
    expect(text).toContain("%94");
    expect(text).toContain("%0,0");
    expect(text.match(/%\d/g)!.length).toBeGreaterThan(8);
    expect(text).not.toMatch(/\d\s?%(?!\d)/);
  });

  it("carries it behind the figure in German and English", async () => {
    expect(await textIn("de")).toMatch(/94\s%/);
    expect(await textIn("en")).toContain("94%");
  });
});
