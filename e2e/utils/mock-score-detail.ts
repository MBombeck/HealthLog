import type { Page, Route } from "@playwright/test";

/**
 * The score page's payload (`detail` on `GET /api/insights/derived`) as a
 * route mock in the contract's shape; the server's own answers are pinned by
 * `tests/integration/routes/parity/insights-score-detail.parity.test.ts`.
 *
 * Thirty days ending today in Europe/Berlin, a `day` query picks one of them,
 * and every request is recorded so a test can see which day was asked for.
 */

export function berlinDay(offset: number): string {
  const now = new Date();
  const local = new Date(
    now.toLocaleString("en-US", { timeZone: "Europe/Berlin" }),
  );
  local.setDate(local.getDate() + offset);
  const y = local.getFullYear();
  const m = String(local.getMonth() + 1).padStart(2, "0");
  const d = String(local.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const READINESS_PARTS = [
  {
    key: "rhr",
    value: 100,
    weight: 0.25,
    observed: { value: 54, unit: "bpm", asOf: "", label: null },
    usual: { value: 58 },
    valuesRoute: "/insights/resting-pulse",
  },
  {
    key: "hrv",
    value: 96,
    weight: 0.25,
    observed: { value: 52, unit: "ms", asOf: "", label: null },
    usual: { value: 46 },
    valuesRoute: "/insights/hrv",
  },
  {
    key: "sleep",
    value: 79,
    weight: 0.25,
    observed: { value: 79, unit: "score", asOf: "", label: null },
    usual: { value: 75 },
    valuesRoute: "/insights/scores/sleep",
  },
  {
    key: "mood",
    value: 62,
    weight: 0.15,
    observed: { value: 62, unit: "score", asOf: "", label: null },
    usual: null,
    valuesRoute: "/insights/mood",
  },
  {
    key: "respiratory",
    value: 100,
    weight: 0.1,
    observed: { value: 14.2, unit: "breaths/min", asOf: "", label: null },
    usual: { value: 14.6 },
    valuesRoute: "/insights/respiratory-rate",
  },
];

const HEALTH_PARTS = [
  {
    key: "BLOOD_PRESSURE",
    value: 82,
    weight: 0.25,
    observed: { value: 124, unit: "mmHg", asOf: "", label: "124/79 mmHg" },
    usual: null,
    valuesRoute: "/insights/blood-pressure",
  },
  {
    key: "ACTIVITY",
    value: 74,
    weight: 0.25,
    observed: { value: 8120, unit: "steps/day", asOf: "", label: null },
    usual: null,
    valuesRoute: "/insights/steps",
  },
  {
    key: "SLEEP",
    value: 88,
    weight: 0.25,
    observed: { value: 452, unit: "min/night", asOf: "", label: null },
    usual: null,
    valuesRoute: "/insights/sleep",
  },
  {
    key: "WELLBEING",
    value: 70,
    weight: 0.25,
    observed: { value: 5, unit: "score", asOf: "", label: "WHO-5 18/25" },
    usual: null,
    valuesRoute: "/mental-wellbeing",
  },
];

const HIGHER_BETTER = [
  { range: { min: 70, max: 100 }, band: "green" },
  { range: { min: 50, max: 69 }, band: "yellow" },
  { range: { min: 0, max: 49 }, band: "red" },
];
const LOAD = [
  { range: { min: 0, max: 30 }, band: "green" },
  { range: { min: 31, max: 50 }, band: "yellow" },
  { range: { min: 51, max: 100 }, band: "red" },
];

function detailFor(metric: string, picked: string | null) {
  const today = berlinDay(0);
  const days = Array.from({ length: 30 }, (_, i) => ({
    day: berlinDay(i - 29),
    value: 70 + ((i * 7) % 20),
  }));
  const day = picked ?? today;
  const point = days.find((d) => d.day === day) ?? null;
  const load = metric === "STRESS_SCORE" || metric === "STRAIN_SCORE";
  const parts =
    metric === "READINESS"
      ? READINESS_PARTS
      : metric === "HEALTH_SCORE"
        ? HEALTH_PARTS
        : [];
  return {
    metric,
    day,
    today,
    score: point?.value ?? null,
    band: point ? (load ? "yellow" : "green") : null,
    coverage: load
      ? { present: 1, required: 1 }
      : { present: parts.length, required: parts.length || 5 },
    comparison: { mean30: 80 },
    withheld: [],
    components: parts,
    days,
    method: {
      origin: load ? "estimate" : "computed",
      inputs: load
        ? [
            {
              key: "hrv",
              weight: null,
              window: { unit: "day", count: 1, against: 7 },
            },
          ]
        : [
            {
              key: "rhr",
              weight: 0.25,
              window: { unit: "day", count: 1, against: 30 },
            },
            {
              key: "sleep",
              weight: 0.25,
              window: { unit: "night", count: 1, against: null },
            },
          ],
      criteria: load ? LOAD : HIGHER_BETTER,
      minimum: metric === "READINESS" ? { count: 2, of: 5 } : null,
      standard: {
        name: "Plews et al. 2013, Sports Medicine",
        url: "https://doi.org/10.1007/s40279-013-0071-8",
      },
      references: [],
    },
  };
}

/** Answer every score page read; returns the days the page asked for. */
export async function mockScoreDetail(
  page: Page,
): Promise<Array<string | null>> {
  const asked: Array<string | null> = [];
  await page.route(/\/api\/insights\/derived\?/, (route: Route) => {
    const url = new URL(route.request().url());
    const metric = url.searchParams.get("metric") ?? "READINESS";
    const day = url.searchParams.get("day");
    asked.push(day);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        data: {
          metric,
          status: "ok",
          value: null,
          coverage: {
            requiredInputs: 5,
            presentInputs: 5,
            historyDays: 30,
            missing: [],
          },
          confidence: { score: 90, band: "high" },
          provenance: {
            inputs: [],
            source: "DAY",
            windowDays: 30,
            computedAt: new Date().toISOString(),
          },
          reason: null,
          assessment: null,
          shortLabel: null,
          detail: detailFor(metric, day),
        },
        error: null,
      }),
    });
  });
  return asked;
}
