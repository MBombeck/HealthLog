import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";

/**
 * The person's own night rating: five faces best first, each named by its
 * level for a screen reader and as a tooltip; the chosen face is the value
 * and its word stands beside the heading. The lowest level wears a tired face, not the mood
 * scale's angry one. The row is absent where the reader may not write the
 * record's measurements.
 */

const caps = { write: true, manage: true };
vi.mock("@/hooks/use-record-capabilities", () => ({
  useRecordCapabilities: () => ({
    canWriteDomain: () => caps.write,
    canManageDomain: () => caps.manage,
  }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: () => undefined }),
  useMutation: () => ({ mutate: () => undefined, isPending: false }),
}));

const { SleepNightRating } = await import("../sleep-rating");

function render(rating: number | null) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <SleepNightRating night="2026-12-12" rating={rating} />
    </I18nProvider>,
  );
}

describe("<SleepNightRating>", () => {
  it("offers five faces under one heading, best first, unnamed on screen", () => {
    const html = render(null);
    const names = [...html.matchAll(/aria-label="([^"]+)"/g)].map((m) => m[1]);
    expect(names).toEqual(["Very good", "Good", "Fair", "Poor", "Very poor"]);
    expect(html).not.toContain('aria-checked="true"');
    // The heading is the only visible text and names the group. It is not
    // "Sleep quality", which on this page is the score of the night.
    expect([...html.matchAll(/>([^<]+)</g)].map((m) => m[1])).toEqual([
      "Sleep rating",
    ]);
    const heading = html.match(/<p id="([^"]+)"/)![1];
    expect(html).toContain(`aria-labelledby="${heading}"`);
  });

  it("marks the stored rating as the value", () => {
    const html = render(4);
    expect(html).toMatch(/aria-checked="true"[^>]*data-level="4"/);
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html).toMatch(/data-slot="sleep-rating-word"[^>]*>Good</);
  });

  it("shows a stored rating without a tap for a reader who may only add", () => {
    caps.manage = false;
    try {
      expect(render(4).match(/ disabled=""/g)).toHaveLength(5);
      expect(render(null)).not.toContain(' disabled=""');
    } finally {
      caps.manage = true;
    }
  });

  it("draws a tired face for the lowest level, not the angry mood face", () => {
    const html = render(null);
    const lowest = html.slice(html.indexOf('data-level="1"'));
    expect(lowest).toContain("lucide-annoyed");
    expect(html).not.toContain("lucide-angry");
  });

  it("is absent where the record's measurements cannot be written", () => {
    caps.write = false;
    try {
      expect(render(3)).toBe("");
    } finally {
      caps.write = true;
    }
  });
});
