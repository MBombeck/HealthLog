/**
 * `<SourceProvenanceView>` draws the server's answer (SSR markup): the day's
 * sources with the used one marked and the reason in words, the person's
 * ladder, and the side-by-side table with the used value in bold. The link
 * from a metric page appears only for a metric the ladder decides for.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";

const state: {
  day: unknown;
  compare: unknown;
  metrics: Record<string, { count: number }>;
} = {
  day: undefined,
  compare: undefined,
  metrics: { SLEEP_DURATION: { count: 30 } },
};

/** The metric and day each render asked the server about. */
const asked: Array<[string, string]> = [];

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/hooks/use-source-provenance", () => ({
  useDayProvenance: (type: string, date: string) => {
    asked.push([type, date]);
    return {
      data: state.day,
      isError: false,
      error: null,
      refetch: vi.fn(),
    };
  },
  useSourceComparison: () => ({
    data: state.compare,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/insights/steps",
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ isAuthenticated: true }),
}));
vi.mock("@/lib/queries/use-insights-presence", () => ({
  useInsightsPresence: () => ({
    data: { metrics: state.metrics },
    isPending: false,
    isError: false,
  }),
}));

import { SourceProvenanceView } from "../source-provenance-view";
import { SourceProvenanceLink } from "../source-provenance-link";

function render(node: React.ReactElement) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">{node}</I18nProvider>,
  );
}

const DAY = {
  type: "SLEEP_DURATION",
  date: "2026-10-01",
  aggregation: "sum",
  ranked: true,
  metricKey: "sleep",
  ladder: ["WHOOP", "OURA"],
  picked: "WHOOP",
  pickReason: "highest_on_ladder",
  sources: [
    {
      source: "WHOOP",
      rank: 0,
      readings: 1,
      value: 420,
      min: 420,
      max: 420,
      firstAt: "",
      lastAt: "",
      unit: "min",
      devices: ["band"],
      pass: null,
    },
    {
      source: "OURA",
      rank: 1,
      readings: 3,
      value: 391,
      min: 30,
      max: 301,
      firstAt: "",
      lastAt: "",
      unit: "min",
      devices: ["ring"],
      pass: "lower_on_ladder",
    },
  ],
};

const COMPARE = {
  type: "SLEEP_DURATION",
  from: "2026-09-02",
  to: "2026-10-01",
  aggregation: "sum",
  ranked: true,
  ladder: ["WHOOP", "OURA"],
  unit: "min",
  sources: [
    { source: "OURA", days: 30 },
    { source: "WHOOP", days: 20 },
  ],
  a: "OURA",
  b: "WHOOP",
  days: [{ date: "2026-10-01", a: 391, b: 420, picked: "WHOOP" }],
  summary: {
    daysA: 30,
    daysB: 20,
    daysBoth: 20,
    meanA: 395,
    meanB: 440,
    meanDifference: 45,
    meanAbsoluteDifference: 45,
    pickedA: 10,
    pickedB: 20,
  },
};

describe("SourceProvenanceView", () => {
  it("names the used source, why, and why the other was not used", () => {
    state.day = DAY;
    state.compare = COMPARE;
    const html = render(
      <SourceProvenanceView
        initialType="SLEEP_DURATION"
        initialDate="2026-10-01"
      />,
    );
    expect(html).toContain('data-source="WHOOP" data-picked="true"');
    expect(html).toContain('data-source="OURA" data-picked="false"');
    expect(html).toContain("stands highest in your source priority");
    expect(html).toContain("Lower in your source priority.");
    // The order is a link to change it, not a list of every source.
    expect(html).not.toContain("Your order for this metric");
    expect(html).toContain("Change the order");
    expect(html).toContain('href="/settings/sources"');
  });

  it("says why the first source of the order stands unused on a day it counted 0", () => {
    const [first, second] = DAY.sources;
    state.day = {
      ...DAY,
      type: "ACTIVITY_STEPS",
      metricKey: "steps",
      ladder: ["APPLE_HEALTH", "GARMIN"],
      picked: "GARMIN",
      pickReason: "only_source",
      sources: [
        { ...first, source: "GARMIN", rank: 1, value: 8000, unit: "steps" },
        {
          ...second,
          source: "APPLE_HEALTH",
          rank: 0,
          value: 0,
          unit: "steps",
          pass: null,
        },
      ],
    };
    state.compare = COMPARE;
    const html = render(
      <SourceProvenanceView
        initialType="ACTIVITY_STEPS"
        initialDate="2026-10-01"
      />,
    );
    expect(html.match(/data-slot="provenance-pass"/g)).toHaveLength(1);
    expect(html).toMatch(
      /data-source="APPLE_HEALTH" data-picked="false"[\s\S]*Counted nothing that day\./,
    );
  });

  it("lines up two sources and marks the used value", () => {
    state.day = DAY;
    state.compare = COMPARE;
    const html = render(
      <SourceProvenanceView
        initialType="SLEEP_DURATION"
        initialDate="2026-10-01"
      />,
    );
    expect(html).toContain('data-slot="provenance-compare-row"');
    expect(html).toMatch(/font-semibold tabular-nums">420/);
    expect(html).toContain("10 / 20");
  });

  it("draws no comparison with fewer than two sources", () => {
    state.day = { ...DAY, sources: [], picked: null, pickReason: null };
    state.compare = {
      ...COMPARE,
      sources: [{ source: "OURA", days: 3 }],
      b: null,
    };
    const html = render(
      <SourceProvenanceView initialType="SLEEP_DURATION" initialDate={null} />,
    );
    expect(html).toContain('data-slot="provenance-day-empty"');
    expect(html).not.toContain('data-slot="provenance-compare"');
  });

  it("offers only metrics with values, and is one empty state without any", () => {
    state.day = DAY;
    state.compare = COMPARE;
    const html = render(
      <SourceProvenanceView initialType={null} initialDate={null} />,
    );
    expect(html).toContain('value="SLEEP_DURATION"');
    expect(html).not.toContain('value="ACTIVITY_STEPS"');

    state.metrics = {};
    const empty = render(
      <SourceProvenanceView initialType="SLEEP_DURATION" initialDate={null} />,
    );
    state.metrics = { SLEEP_DURATION: { count: 30 } };
    expect(empty).toContain('data-slot="provenance-empty"');
    expect(empty).not.toContain('data-slot="provenance-day"');
    expect(empty).toContain('href="/settings/integrations"');
  });

  it("keeps a linked metric without values instead of swapping it unannounced", () => {
    state.day = DAY;
    state.compare = COMPARE;
    const html = render(
      <SourceProvenanceView initialType="ACTIVITY_STEPS" initialDate={null} />,
    );
    expect(html).toMatch(/<option[^>]*value="ACTIVITY_STEPS"[^>]*selected/);
    expect(html).toContain('value="SLEEP_DURATION"');
  });

  it("labels the range with the charts' short day labels and spells them out", () => {
    state.day = DAY;
    state.compare = COMPARE;
    const html = render(
      <SourceProvenanceView initialType="SLEEP_DURATION" initialDate={null} />,
    );
    for (const days of ["30", "90", "365"]) {
      expect(html).toMatch(
        new RegExp(
          `data-slot="provenance-range-${days}"[^>]*title="${days} days"[^>]*>${days}d<|title="${days} days"[^>]*data-slot="provenance-range-${days}"[^>]*>${days}d<`,
        ),
      );
    }
  });

  it("opens on the person's day for steps and on the UTC day for a reading", () => {
    // 00:30 on the 24th in Berlin, the zone of an account that names none.
    vi.useFakeTimers({ now: new Date("2026-12-23T23:30:00.000Z") });
    try {
      asked.length = 0;
      for (const type of ["ACTIVITY_STEPS", "WEIGHT"] as const) {
        render(<SourceProvenanceView initialType={type} initialDate={null} />);
      }
      expect(asked).toEqual([
        ["ACTIVITY_STEPS", "2026-12-24"],
        ["WEIGHT", "2026-12-23"],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("SourceProvenanceLink", () => {
  it("links ranked metrics and stays away from the rest", () => {
    expect(render(<SourceProvenanceLink type="ACTIVITY_STEPS" />)).toContain(
      "/insights/sources?type=ACTIVITY_STEPS&amp;from=%2Finsights%2Fsteps",
    );
    expect(render(<SourceProvenanceLink type="BLOOD_GLUCOSE" />)).toBe("");
  });
});
