import { describe, expect, it } from "vitest";

import type { RelatedLink } from "@/lib/links/related";

import { relatedChips } from "../record-links";

const t: Parameters<typeof relatedChips>[0] = (key: string) => key;
const format = {
  date: (iso: string) => `instant ${iso}`,
} as unknown as Parameters<typeof relatedChips>[1];
const calendarDate = (iso: string) => `day ${iso.slice(0, 10)}`;

function row(kind: RelatedLink["kind"], date: string): RelatedLink {
  return {
    kind,
    id: `${kind}-1`,
    label: "Label",
    date,
    href: "/x",
    via: "direct",
  } as RelatedLink;
}

describe("relatedChips dates", () => {
  it("reads a document's filing date as the calendar day it is", () => {
    const [chip] = relatedChips(t, format, calendarDate, [
      row("document", "2026-05-12T00:00:00.000Z"),
    ]);
    expect(chip!.dateLabel).toBe("day 2026-05-12");
  });

  it("reads a vaccination's dose day as a calendar day too", () => {
    const [chip] = relatedChips(t, format, calendarDate, [
      row("vaccination", "2026-05-12T00:00:00.000Z"),
    ]);
    expect(chip!.dateLabel).toBe("day 2026-05-12");
  });

  it("keeps an instant, such as a lab result's time taken, in the reader's zone", () => {
    const [chip] = relatedChips(t, format, calendarDate, [
      row("labResult", "2026-05-12T07:30:00.000Z"),
    ]);
    expect(chip!.dateLabel).toBe("instant 2026-05-12T07:30:00.000Z");
  });
});
