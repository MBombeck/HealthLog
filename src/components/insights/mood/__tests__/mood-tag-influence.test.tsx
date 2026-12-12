import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";
import {
  MoodTagInfluence,
  type MoodTagInfluenceRow,
} from "../mood-tag-influence";

function render(node: React.ReactNode) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">{node}</I18nProvider>,
  );
}

function flatRow(over: Partial<MoodTagInfluenceRow> = {}): MoodTagInfluenceRow {
  return {
    tag: "exercise",
    labelKey: null,
    categoryKey: null,
    icon: null,
    withDays: 14,
    withoutDays: 14,
    withAvg: 4.5,
    withoutAvg: 2.5,
    delta: 2,
    pValue: 0.001,
    confidence: "high",
    ...over,
  };
}

describe("<MoodTagInfluence>", () => {
  it("renders nothing for an empty list", () => {
    expect(render(<MoodTagInfluence rows={[]} />)).toBe("");
  });

  it("shows a flat tag verbatim with a signed delta and nothing else", () => {
    const html = render(<MoodTagInfluence rows={[flatRow()]} />);
    expect(html).toContain("exercise");
    expect(html).toContain("+2.0");
    // No confidence chip and no "average with / without" sentence.
    expect(html).not.toContain("High confidence");
    expect(html).not.toContain("4.5");
    expect(html).toContain('data-confidence="high"');
    expect(html).toContain('data-slot="mood-tag-influence"');
    expect(html).toContain('data-direction="up"');
  });

  it("renders a negative delta as a down row without a plus sign", () => {
    const html = render(
      <MoodTagInfluence
        rows={[
          flatRow({ tag: "poor_sleep", delta: -1.4, confidence: "medium" }),
        ]}
      />,
    );
    expect(html).toContain("-1.4");
    expect(html).not.toContain("+-1.4");
    expect(html).toContain('data-direction="down"');
    expect(html).not.toContain("Medium confidence");
  });

  it("resolves a structured tag label key", () => {
    const html = render(
      <MoodTagInfluence
        rows={[
          flatRow({
            tag: "happy",
            labelKey: "charts.weekdaysFull.mon",
            categoryKey: "feelings",
            icon: "Smile",
          }),
        ]}
      />,
    );
    expect(html).toContain("Monday");
    expect(html).not.toContain("charts.weekdaysFull.mon");
  });

  it("prefers a custom tag's decrypted label over its raw labelKey", () => {
    // A custom tag's labelKey mirrors its raw `custom:<uuid>` key — the
    // decrypted label must win or the row prints the uuid.
    const html = render(
      <MoodTagInfluence
        rows={[
          flatRow({
            tag: "custom:abc-123",
            labelKey: "custom:abc-123",
            label: "Migraine",
            categoryKey: "custom",
            icon: "Tag",
          }),
        ]}
      />,
    );
    expect(html).toContain("Migraine");
    expect(html).not.toContain("custom:abc-123");
  });

  it("does not render a local generic disclaimer", () => {
    const html = render(
      <MoodTagInfluence rows={[flatRow(), flatRow({ tag: "social" })]} />,
    );
    // The generic "associations, not causes" caveat now lives once in the
    // page-level Insights footer, not on this list.
    expect(html).not.toContain("not proof of cause");
  });
});
