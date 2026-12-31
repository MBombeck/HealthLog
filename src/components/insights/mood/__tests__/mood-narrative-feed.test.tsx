import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";
import {
  MoodNarrativeFeed,
  type MoodNarrativeItem,
} from "../mood-narrative-feed";
import { MoodInTargetTile } from "../mood-in-target-tile";

function render(node: React.ReactNode) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">{node}</I18nProvider>,
  );
}

describe("<MoodNarrativeFeed>", () => {
  it("renders nothing for an empty feed (no platitude placeholders)", () => {
    expect(render(<MoodNarrativeFeed items={[]} />)).toBe("");
  });

  it("resolves the weekday key inside the sentence", () => {
    const items: MoodNarrativeItem[] = [
      {
        kind: "weekday-dip",
        messageKey: "insights.mood.narrative.weekdayDip",
        vars: { weekdayKey: "charts.weekdaysFull.mon", delta: "0.8" },
      },
    ];
    const html = render(<MoodNarrativeFeed items={items} />);
    expect(html).toContain("Monday");
    expect(html).toContain("0.8");
    expect(html).toContain("dips most");
    expect(html).toContain('data-slot="mood-narrative-feed"');
  });

  it("leaves out the tag lift and drop, which the influence list shows", () => {
    const items: MoodNarrativeItem[] = [
      {
        kind: "tag-lift",
        messageKey: "insights.mood.narrative.tagLift",
        vars: { tag: "productive", delta: "0.8" },
      },
      {
        kind: "tag-drop",
        messageKey: "insights.mood.narrative.tagDrop",
        vars: { tag: "tired", delta: "1.1" },
      },
    ];
    expect(render(<MoodNarrativeFeed items={items} />)).toBe("");
  });

  it("renders one row per takeaway in order", () => {
    const items: MoodNarrativeItem[] = [
      {
        kind: "in-target",
        messageKey: "insights.mood.narrative.inTarget",
        vars: { pct: "72" },
      },
      {
        kind: "time-of-day",
        messageKey: "insights.mood.narrative.timeOfDay",
        vars: { bucket: "morning", value: "4.2" },
      },
    ];
    const html = render(<MoodNarrativeFeed items={items} />);
    expect((html.match(/<li/g) ?? []).length).toBe(2);
    expect(html).toContain("72%");
    expect(html).toContain("4.2");
  });
});

describe("<MoodInTargetTile>", () => {
  it("renders nothing when the percentage is unavailable", () => {
    expect(render(<MoodInTargetTile pct={null} />)).toBe("");
  });

  it("shows the rounded in-target percentage", () => {
    const html = render(<MoodInTargetTile pct={71.6} />);
    expect(html).toContain("72%");
    // The title says it; no caption repeats it.
    expect(html).not.toContain("good-mood range");
  });
});
