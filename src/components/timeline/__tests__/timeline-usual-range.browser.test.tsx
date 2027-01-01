/**
 * The usual range belongs to the point that is held: it is asked for as of
 * the day that point opens, and another point's range never stands on it.
 * The page as mounted, its reads answered by a stubbed network.
 *
 * All data invented.
 */
import { expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import type { TimelineResponse } from "@/lib/day/contract";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { setSearch } from "../../../../tests/browser/url";
import { bucketStart, todayKeyIn } from "../timeline-dates";
import { TimelineView } from "../timeline-view";

const OLD = "2024-01-01";
const TODAY = todayKeyIn("Europe/Berlin");
/** The quarter that is still running. */
const NEW = bucketStart(TODAY, "quarter", 1);

const timeline: TimelineResponse = {
  zoom: "all",
  range: { from: OLD, to: TODAY, dataFrom: OLD },
  bucket: "quarter",
  weekStart: 1,
  lanes: [],
  standing: [],
  series: [
    {
      key: "WEIGHT",
      unit: "kg",
      points: [
        { t: OLD, mean: 90, count: 40 },
        { t: NEW, mean: 80, count: 40 },
      ],
    },
  ],
  availableSeries: ["WEIGHT"],
  labSeries: [],
  availableLabs: [],
  symptomSeries: [],
  availableSymptoms: [],
  customMetricSeries: [],
  availableCustomMetrics: [],
  notable: [],
};

it("shows each point the range as of its own day", async () => {
  await page.viewport(1280, 900);
  setSearch("?zoom=all");
  const net = stubFetch()
    .on("GET", "/api/timeline", { data: timeline })
    .on("GET", "/api/timeline/usual-range", (request) => {
      const date = new URL(
        request.path,
        window.location.origin,
      ).searchParams.get("date");
      const lo = date === OLD ? 88 : date === NEW ? 78 : 60;
      return { data: { key: "WEIGHT", band: { lo, hi: lo + 4, n: 30 } } };
    })
    .on("GET", "/api/timeline/readiness", {
      data: { verdict: "carries", since: OLD, lanes: [] },
    })
    .on("GET", "/api/life-events", { data: { events: [] } });
  await renderWithApp(<TimelineView />, {
    user: { timezone: "Europe/Berlin", modules: { timeline: true } },
  });
  const target = (t: string) =>
    document.querySelector<HTMLButtonElement>(
      `[data-slot="timeline-point-target"][data-series="WEIGHT"][data-t="${t}"]`,
    );
  const range = () =>
    document.querySelector('[data-slot="timeline-usual-range"]')?.textContent;

  // The number at the highest point, the older of the two.
  const highest = () =>
    document.querySelector(
      `[data-slot="timeline-series-extreme"][data-t="${OLD}"]`,
    );

  await expect.poll(() => target(NEW)).not.toBeNull();
  target(NEW)!.focus();
  await expect.poll(range).toMatch(/78.*82/);
  expect(range()).not.toContain("then");
  expect(highest()).not.toBeNull();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.poll(range).toMatch(/^Your usual range then: 88.*92/);
  // The held point's ring stands where its number would, and its card says it.
  expect(highest()).toBeNull();
  expect(
    net
      .calls("GET", "/api/timeline/usual-range")
      .map((c) =>
        new URL(c.path, window.location.origin).searchParams.get("date"),
      ),
  ).toEqual([NEW, OLD]);
});
