/**
 * A surface a delegate can open draws no link to a page the shell closes to
 * them. The data behind the day view, the start page and the timeline is
 * shared; the Insights pages it used to link are not, and answered every tap
 * with "not part of what was shared".
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Activity } from "lucide-react";

import { DayGkiTile } from "@/components/day/day-gki-tile";
import { DayNutrientsSection } from "@/components/day/day-nutrients";
import { DayScores } from "@/components/day/day-scores";
import { DayEvents } from "@/components/day/day-sections";
import { ScoreRingTile } from "@/components/insights/derived/score-ring-tile";
import {
  TODAY,
  fullTimeline,
  wordsIn,
} from "@/components/timeline/__tests__/timeline-fixture";
import { SeriesNameLinks } from "@/components/timeline/timeline-chart";
import { layoutTimeline } from "@/components/timeline/timeline-geometry";
import type { DayEvent, DayScore } from "@/lib/day/contract";
import { I18nProvider } from "@/lib/i18n/context";
import type { RecordViewer } from "@/lib/sharing/record-page-surfaces";

const GKI = {
  at: "2026-11-01T08:00:00.000Z",
  value: 5,
  ketoneId: "k1",
  glucoseId: "g1",
  glucoseAt: "2026-11-01T08:00:00.000Z",
  ketonesMmol: 1,
  glucoseMmol: 5,
};
const RECOVERY: DayScore = {
  key: "recovery",
  value: 70,
  max: 100,
  source: "COMPUTED",
  band: null,
};
const WORKOUT: DayEvent = {
  id: "w1",
  kind: "workout",
  section: "workouts",
  title: "running",
  meta: null,
  note: null,
  at: null,
  href: "/insights/workouts/w1",
  docs: [],
};
const timeline = fullTimeline();
const LAYOUT = layoutTimeline({
  width: 1200,
  window: { from: "2025-10-01", to: "2026-10-31" },
  lanes: timeline.lanes,
  series: timeline.series.filter((s) => s.key === "WEIGHT"),
  bucket: timeline.bucket,
  words: wordsIn("en"),
  startMissing: "?",
  today: TODAY,
});

const OWN: RecordViewer = {
  inSharedRecord: false,
  recordKind: "self",
  level: null,
  sections: null,
};
const viewer = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/hooks/use-record-capabilities", () => ({
  useRecordCapabilities: () => viewer.current,
}));

function hrefsFor(as: RecordViewer): string[] {
  viewer.current = as;
  const html = renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <DayGkiTile points={[GKI]} />
      <DayNutrientsSection
        nutrients={[{ code: "energy", amount: 2000, unit: "kcal" }]}
      />
      <DayScores scores={[RECOVERY]} />
      <DayEvents events={[WORKOUT]} />
      <ScoreRingTile
        size="wide"
        id="health"
        href="/insights/health-score"
        icon={Activity}
        label="Health score"
        shortLabel="Health"
        score={80}
        band={undefined}
        stale={false}
        line={null}
      />
      <SeriesNameLinks layout={LAYOUT} seriesLabel={(key) => key} />
    </I18nProvider>,
  );
  return [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
}

describe("links drawn from a record's data", () => {
  it("lead to every page on the reader's own record", () => {
    expect(
      hrefsFor(OWN).filter((href) => href.startsWith("/insights")),
    ).toHaveLength(6);
  });

  it("lead only to pages that open for a delegate", () => {
    const delegate: RecordViewer = {
      inSharedRecord: true,
      recordKind: "shared",
      level: "read",
      sections: null,
    };
    expect(hrefsFor(delegate)).toEqual([]);
  });

  it("keep leading everywhere for a managed profile's guardian", () => {
    expect(
      hrefsFor({
        inSharedRecord: true,
        recordKind: "managed",
        level: "manage",
        sections: null,
      }),
    ).toEqual(hrefsFor(OWN));
  });
});
