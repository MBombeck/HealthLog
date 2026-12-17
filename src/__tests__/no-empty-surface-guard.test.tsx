import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { I18nProvider } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";

/**
 * What has no data is not shown (`src/lib/data/shown.ts`).
 *
 * A shared card, chart card, list bar or caption fed an answer with nothing
 * in it renders nothing: no empty card, no "0", no "—", no "no data yet"
 * line. The one empty state a page may carry is its own page-level prompt,
 * and on the dashboard that prompt only appears when no card counts as one.
 *
 * Every dashboard chart-row card is checked through its data floor (a card
 * whose `visible` passes on an empty record fails here), and the shared
 * building blocks are rendered with settled, empty answers.
 */

vi.mock("@/lib/api/api-fetch", async (importOriginal) => ({
  ApiError: (await importOriginal<typeof import("@/lib/api/api-fetch")>())
    .ApiError,
  apiGet: () => new Promise(() => {}),
  apiPost: () => new Promise(() => {}),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/insights",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { modules: {} },
    isAuthenticated: true,
    isLoading: false,
  }),
}));

import {
  CHART_TILES,
  visibleChartTiles,
} from "@/components/dashboard/tiles/chart-tiles";
import type { DashboardTileContext } from "@/components/dashboard/tiles/tile-context";
import { resolveDataFloors } from "@/components/dashboard/tiles/data-floors";
import { canReadPresence } from "@/lib/queries/use-insights-presence";
import { InsightsTabStrip } from "@/components/insights/insights-tab-strip";
import { leavesScorePage } from "@/components/insights/score-page/score-page-leave";
import { resolveDashboardFirstPaintGate } from "@/components/dashboard/dashboard-gates";
import { RecentWorkoutsTile } from "@/components/dashboard/recent-workouts-tile";
import { BpTimeOfDayCard } from "@/components/insights/blood-pressure/bp-time-of-day-card";
import { TrendAnnotation } from "@/components/insights/trend-annotation";
import { hasProfileSummaryData } from "@/components/records/profile-summary";
import { FilterBar } from "@/components/ui/filter-bar";
import { hasCount } from "@/lib/data/shown";

/** Settled, empty presence and achievements answers. */
const settledEmpty = {
  user: true,
  presence: {
    readable: true,
    isLoading: false,
    isError: false,
    data: {
      hasMedication: false,
      hasWorkouts: false,
      hasPreventiveCare: false,
    },
  },
  achievements: {
    isLoading: false,
    isError: false,
    unlockedCount: 0,
  },
};

/**
 * A record with nothing in it, every card switched on, the layout resolved.
 * The floors come from the same derivation the dashboard's context runs.
 */
function emptyContext(): DashboardTileContext {
  const { dataFloors } = resolveDataFloors(settledEmpty);
  return {
    isChartVisible: () => true,
    summaries: {},
    moodSummary: undefined,
    user: { heightCm: 180, modules: {} },
    layoutResolved: true,
    dataFloors,
  } as unknown as DashboardTileContext;
}

function makeClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, retryOnMount: false, staleTime: Infinity },
    },
  });
}

function render(node: React.ReactNode, client = makeClient()): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en">{node}</I18nProvider>
    </QueryClientProvider>,
  );
}

describe("the shared rule", () => {
  it("counts only cells with readings", () => {
    expect(hasCount(undefined)).toBe(false);
    expect(hasCount(null)).toBe(false);
    expect(hasCount({ count: 0 })).toBe(false);
    expect(hasCount({ count: null })).toBe(false);
    expect(hasCount({ count: 3 })).toBe(true);
  });
});

describe("dashboard: the data floors", () => {
  it("are all closed for a settled, empty record", () => {
    const { dataFloors, floorsPending } = resolveDataFloors(settledEmpty);
    expect(Object.values(dataFloors)).not.toContain(true);
    expect(floorsPending).toBe(false);
  });

  it("open when an answer failed: an outage hides nothing", () => {
    const { dataFloors } = resolveDataFloors({
      ...settledEmpty,
      presence: {
        readable: true,
        isLoading: false,
        isError: true,
        data: undefined,
      },
      achievements: { isLoading: false, isError: true, unlockedCount: 0 },
    });
    expect(Object.values(dataFloors)).not.toContain(false);
  });

  it("stay closed, and never wait, where the record may not ask", () => {
    const { dataFloors, floorsPending } = resolveDataFloors({
      ...settledEmpty,
      presence: {
        readable: false,
        isLoading: true,
        isError: false,
        data: undefined,
      },
    });
    expect([
      dataFloors.medications,
      dataFloors.workouts,
      dataFloors.preventiveCare,
    ]).toEqual([false, false, false]);
    expect(floorsPending).toBe(false);
  });

  it("ask for presence wherever the dashboard opens", () => {
    // The route is a read over the whole record: every whole-record grant,
    // read level included, opens the dashboard and gets the answer. A grant
    // scoped to sections opens no dashboard, and the route refuses it, so it
    // never asks (a refusal is the grant-loss code and would evict).
    const viewer = (
      level: "read" | "write" | "manage",
      sections: ("labs" | "medications")[] | null,
    ) => ({
      inSharedRecord: true,
      recordKind: "shared" as const,
      level,
      sections,
    });
    expect(
      canReadPresence({
        inSharedRecord: false,
        recordKind: "self",
        level: null,
        sections: null,
      }),
    ).toBe(true);
    expect(canReadPresence(viewer("read", null))).toBe(true);
    expect(canReadPresence(viewer("write", null))).toBe(true);
    expect(canReadPresence(viewer("manage", null))).toBe(true);
    expect(canReadPresence(viewer("manage", ["labs", "medications"]))).toBe(
      false,
    );
  });

  it("hold the page's empty state while an answer is loading", () => {
    expect(
      resolveDataFloors({
        ...settledEmpty,
        presence: {
          readable: true,
          isLoading: true,
          isError: false,
          data: undefined,
        },
      }).floorsPending,
    ).toBe(true);
    expect(
      resolveDataFloors({
        ...settledEmpty,
        achievements: { isLoading: true, isError: false, unlockedCount: 0 },
      }).floorsPending,
    ).toBe(true);
    expect(
      resolveDataFloors({ ...settledEmpty, user: false }).floorsPending,
    ).toBe(true);
  });

  it("open on data", () => {
    const { dataFloors } = resolveDataFloors({
      ...settledEmpty,
      presence: {
        readable: true,
        isLoading: false,
        isError: false,
        data: {
          hasMedication: true,
          hasWorkouts: true,
          hasPreventiveCare: true,
        },
      },
      achievements: { isLoading: false, isError: false, unlockedCount: 2 },
    });
    expect(Object.values(dataFloors)).not.toContain(false);
  });
});

describe("dashboard: no card without data", () => {
  it("checks a non-empty set of cards", () => {
    // An empty `CHART_TILES` would turn every `it.each` below into nothing.
    expect(CHART_TILES.length).toBeGreaterThan(0);
  });

  it.each(CHART_TILES.map((tile) => [tile.id, tile] as const))(
    "%s has a data floor",
    (_id, tile) => {
      expect(tile.visible(emptyContext())).toBe(false);
    },
  );

  it("leaves the chart row empty for an empty record", () => {
    expect(visibleChartTiles(emptyContext())).toEqual([]);
  });

  it("shows no companion card on a record with no data", () => {
    // Every account unlocks something at its first sign-in.
    const ctx = emptyContext();
    (ctx as { dataFloors: { achievements: boolean } }).dataFloors.achievements =
      true;
    expect(visibleChartTiles(ctx)).toEqual([]);
    expect(visibleChartTiles(ctx, 1).map((tile) => tile.id)).toEqual([
      "achievements",
    ]);
  });

  it("shows the page's one capture prompt once the floors have answered", () => {
    const base = {
      trendCardCount: 0,
      chartCount: 0,
      configuredTileCount: 6,
      primaryLoading: false,
    };
    expect(resolveDashboardFirstPaintGate(base).showEmptyState).toBe(true);
    expect(
      resolveDashboardFirstPaintGate({ ...base, floorsPending: true })
        .showEmptyState,
    ).toBe(false);
  });

  it("renders no workouts card without a workout", () => {
    const client = makeClient();
    client.setQueryData(queryKeys.workoutsRecentList({ limit: 3 }), {
      workouts: [],
      total: 0,
    });
    expect(render(<RecentWorkoutsTile />, client)).toBe("");
  });
});

describe("insights: no page without data", () => {
  it("the tab strip offers only Overview and the catalog for an empty record", () => {
    const html = render(
      <InsightsTabStrip
        availability={{
          summaries: {},
          hasMood: false,
          hasMedication: false,
          hasWorkouts: false,
          hasNutrients: false,
        }}
        hasEcgRecordings={false}
        hasDeviceRecovery={false}
      />,
    );
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs).toEqual(["/insights", "/insights/catalog"]);
  });

  it("a score page leaves only when the score never had a value", () => {
    const empty = { days: [], score: null };
    expect(leavesScorePage({ day: null, detail: empty, known: false })).toBe(
      true,
    );
    expect(leavesScorePage({ day: null, detail: empty, known: true })).toBe(
      false,
    );
    expect(
      leavesScorePage({ day: null, detail: empty, known: undefined }),
    ).toBe(false);
  });
});

describe("shared building blocks: nothing without data", () => {
  it("a filter bar over an empty, unfiltered list is not drawn", () => {
    const html = render(
      <FilterBar isFiltered={false} onReset={() => {}} total={0} count="0">
        <span>pill</span>
      </FilterBar>,
    );
    expect(html).toBe("");
  });

  it("a filtered list with no match keeps its reset but shows no zero", () => {
    const html = render(
      <FilterBar isFiltered onReset={() => {}} total={0} count="0 results">
        <span>pill</span>
      </FilterBar>,
    );
    expect(html).toContain("pill");
    expect(html).not.toContain("0 results");
  });

  it("a time-of-day card with no part above the floor is not drawn", () => {
    const client = makeClient();
    const part = (p: "morning" | "midday" | "evening", start: number) => ({
      part: p,
      startHour: start,
      endHour: start + 6,
      readingCount: 1,
      systolic: null,
      diastolic: null,
      pulseReadingCount: 0,
      pulse: null,
    });
    client.setQueryData(queryKeys.bpTimeOfDay(30), {
      timeZone: "Europe/Berlin",
      minReadings: 3,
      readingCount: 3,
      parts: [part("morning", 5), part("midday", 11), part("evening", 17)],
      morningEveningDifference: null,
    });
    const html = render(
      <BpTimeOfDayCard
        days={30}
        chartPart="all"
        onChartPartChange={() => {}}
      />,
      client,
    );
    expect(html).toBe("");
    expect(html).not.toContain("—");
  });

  it("a trend without an annotation carries no caption", () => {
    expect(
      render(
        <TrendAnnotation metric="bp" annotation={null} status="needs_data" />,
      ),
    ).toBe("");
  });

  it("a profile with nothing recorded has no section", () => {
    expect(
      hasProfileSummaryData({ allergies: [], familyHistory: [], facts: [] }),
    ).toBe(false);
  });
});
