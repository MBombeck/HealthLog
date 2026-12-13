/**
 * The sleep question never nags: three "Later" on the question within two
 * weeks, with no night rated since the first of them, pause it until the
 * oldest of those three leaves the two weeks. A rating ends the pause. It
 * is offered only on the reader's own record, and to an app only when the
 * app names the category.
 */
import { describe, expect, it } from "vitest";

import { offersSleepAsk, sleepAskPaused } from "@/lib/daily/sleep-rating-ask";

const TODAY = "2026-12-20";

describe("sleepAskPaused", () => {
  it("pauses after three Later in two weeks with nothing rated", () => {
    expect(
      sleepAskPaused({
        today: TODAY,
        laterDays: ["2026-12-10", "2026-12-14", "2026-12-19"],
        ratedDays: [],
      }),
    ).toBe(true);
  });

  it("asks again once the oldest Later is two weeks old", () => {
    expect(
      sleepAskPaused({
        today: TODAY,
        laterDays: ["2026-12-06", "2026-12-14", "2026-12-19"],
        ratedDays: [],
      }),
    ).toBe(false);
  });

  it("asks after two Later, and after a night rated in between", () => {
    expect(
      sleepAskPaused({
        today: TODAY,
        laterDays: ["2026-12-14", "2026-12-19"],
        ratedDays: [],
      }),
    ).toBe(false);
    expect(
      sleepAskPaused({
        today: TODAY,
        laterDays: ["2026-12-10", "2026-12-14", "2026-12-19"],
        ratedDays: ["2026-12-12"],
      }),
    ).toBe(false);
  });
});

describe("offersSleepAsk", () => {
  it("offers on the reader's own record in the browser", () => {
    expect(
      offersSleepAsk({ authMethod: "cookie", grantId: null, declared: null }),
    ).toBe(true);
  });

  it("never to a delegate", () => {
    expect(
      offersSleepAsk({ authMethod: "cookie", grantId: "g1", declared: null }),
    ).toBe(false);
  });

  it("to an app only when it names sleep_rating", () => {
    expect(
      offersSleepAsk({ authMethod: "bearer", grantId: null, declared: null }),
    ).toBe(false);
    expect(
      offersSleepAsk({
        authMethod: "bearer",
        grantId: null,
        declared: "feature_offer",
      }),
    ).toBe(false);
    expect(
      offersSleepAsk({
        authMethod: "bearer",
        grantId: null,
        declared: "feature_offer, sleep_rating",
      }),
    ).toBe(true);
  });
});
