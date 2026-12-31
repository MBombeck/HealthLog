import { describe, expect, it } from "vitest";

import {
  isDismissibleHintId,
  nextDismissedHints,
} from "@/lib/hints/dismissible-hints";

import { deviceNoticeCard } from "../device-notice-card";

const NOW = new Date("2026-12-30T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

function notice(id: string, happened: number, arrived = happened) {
  return { id, measuredAt: daysAgo(happened), createdAt: daysAgo(arrived) };
}

function card(
  notices: ReturnType<typeof notice>[],
  dismissedHints: string[] = [],
  recordId = "rec1",
) {
  return deviceNoticeCard({ recordId, notices, dismissedHints, now: NOW });
}

describe("deviceNoticeCard", () => {
  it("leaves out a notice from years ago, also one imported today", () => {
    expect(card([notice("old", 800)])).toEqual({
      days: 30,
      eventIds: [],
      putAwayId: null,
    });
    expect(card([notice("a", 1), notice("old", 800, 0)]).eventIds).toEqual([
      "a",
    ]);
  });

  it("keeps a notice in sight for its thirty days until somebody puts it away", () => {
    expect(card([notice("a", 29)]).eventIds).toEqual(["a"]);
    expect(card([notice("a", 31)]).eventIds).toEqual([]);
  });

  it("puts away what stood there, and a new one comes back alone", () => {
    const seen = [notice("a", 2), notice("b", 5)];
    const id = card(seen).putAwayId!;
    expect(isDismissibleHintId(id)).toBe(true);
    const hints = nextDismissedHints([], { dismiss: [id] });
    expect(card(seen, hints)).toEqual({
      days: 30,
      eventIds: [],
      putAwayId: null,
    });
    expect(card([notice("new", 0), ...seen], hints).eventIds).toEqual(["new"]);
  });

  it("shows a notice that happened before the card was put away but arrived after", () => {
    const seen = [notice("a", 2)];
    const hints = [card(seen).putAwayId!];
    expect(card([...seen, notice("late", 6, 1)], hints).eventIds).toEqual([
      "late",
    ]);
  });

  it("does not carry a put-away card over to another record", () => {
    const hints = [card([notice("a", 1)]).putAwayId!];
    expect(card([notice("x", 3)], hints, "rec2").eventIds).toEqual(["x"]);
    expect(card([notice("x", 3)], hints, "rec").eventIds).toEqual(["x"]);
  });

  it("ignores the bare family, which would hide every later notice", () => {
    expect(card([notice("a", 1)], ["rhythm-events"]).eventIds).toEqual(["a"]);
  });
});
