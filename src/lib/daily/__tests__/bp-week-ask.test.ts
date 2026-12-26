import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  measurement: { findFirst: vi.fn() },
  dismissedPriorityItem: { count: vi.fn() },
  bpHomeWeek: { count: vi.fn() },
}));
const latest = vi.hoisted(() => vi.fn());
const held = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/bp-home-week/read", () => ({ readLatestBpHomeWeek: latest }));
vi.mock("@/lib/rollups/measurement-coverage", () => ({
  probeRollupCoverage: held,
}));

import { resolveDailyAsks, type DailyAsk } from "@/lib/daily/asks";
import { offersBpWeekAsk, readBpWeekOffer } from "@/lib/daily/bp-week-ask";
import { buildBpWeekAsk } from "@/lib/daily/bp-week-ask-row";
import { isDismissibleItemKey } from "@/lib/daily/priority-item";
import { getServerTranslator } from "@/lib/i18n/server-translator";

const NOW = new Date("2027-01-20T12:00:00.000Z");
const KEY = "bp_week_offer:e1";

beforeEach(() => {
  vi.clearAllMocks();
  db.measurement.findFirst.mockResolvedValue({
    id: "e1",
    measuredAt: new Date("2027-01-18T08:00:00.000Z"),
  });
  db.dismissedPriorityItem.count.mockResolvedValue(0);
  db.bpHomeWeek.count.mockResolvedValue(0);
  latest.mockResolvedValue(null);
  held.mockResolvedValue(new Map([["HYPERTENSION_EVENT", false]]));
});

describe("when the week is offered", () => {
  it("after a notification of the last fourteen days", async () => {
    await expect(readBpWeekOffer("u1", NOW)).resolves.toBe(KEY);
    expect(db.measurement.findFirst.mock.calls[0][0].where).toMatchObject({
      userId: "u1",
      type: "HYPERTENSION_EVENT",
      deletedAt: null,
      measuredAt: { gte: new Date("2027-01-06T12:00:00.000Z") },
    });
  });

  it("reads nothing for a record that never held a notification", async () => {
    held.mockResolvedValue(new Map([["BLOOD_PRESSURE_SYS", true]]));
    await expect(readBpWeekOffer("u1", NOW)).resolves.toBeNull();
    expect(db.measurement.findFirst).not.toHaveBeenCalled();
    expect(db.dismissedPriorityItem.count).not.toHaveBeenCalled();
  });

  it("not without one, not after a no, not after or during a week", async () => {
    db.measurement.findFirst.mockResolvedValueOnce(null);
    await expect(readBpWeekOffer("u1", NOW)).resolves.toBeNull();

    db.dismissedPriorityItem.count.mockResolvedValueOnce(1);
    await expect(readBpWeekOffer("u1", NOW)).resolves.toBeNull();
    // The no covers every later notification: it is looked up by prefix.
    expect(db.dismissedPriorityItem.count.mock.calls[0][0].where).toMatchObject(
      {
        itemKey: { startsWith: "bp_week_offer:" },
        dismissedAt: { gte: new Date("2026-10-22T12:00:00.000Z") },
      },
    );

    db.bpHomeWeek.count.mockResolvedValueOnce(1);
    await expect(readBpWeekOffer("u1", NOW)).resolves.toBeNull();

    latest.mockResolvedValueOnce({ status: "active" });
    await expect(readBpWeekOffer("u1", NOW)).resolves.toBeNull();
  });
});

describe("who it is put to", () => {
  const asks = (
    authMethod: "cookie" | "bearer",
    declared: string | null,
    grantId: string | null = null,
  ) => offersBpWeekAsk({ authMethod, declared, grantId });
  it("the reader's own record, and an app only when it names the offer", () => {
    expect(asks("cookie", null)).toBe(true);
    expect(asks("bearer", null)).toBe(false);
    expect(asks("bearer", "feature_offer, sleep_rating")).toBe(false);
    expect(asks("bearer", "sleep_rating, bp_week_offer")).toBe(true);
    expect(asks("cookie", null, "grant")).toBe(false);
  });
});

describe("the row", () => {
  const row = buildBpWeekAsk(getServerTranslator("en").t, KEY);
  const resolve = (over: Partial<Parameters<typeof resolveDailyAsks>[0]>) =>
    resolveDailyAsks({
      candidates: [],
      adminAsk: null,
      featureAsks: [row],
      snoozedItemKeys: new Set(),
      today: "2027-01-20",
      restMode: false,
      now: NOW,
      ...over,
    }).map((ask: DailyAsk) => ask.kind);

  it("asks Start or No and never names what prompted it", () => {
    expect(row).toEqual({
      kind: "bp_week_offer",
      tier: "due",
      itemKey: KEY,
      title: "Blood pressure",
      body: "Measure a week",
      subject: null,
      actions: [
        {
          labelKey: "daily.action.start",
          intent: "bp_week.start",
          href: "/insights/blood-pressure",
        },
        { labelKey: "daily.action.no", intent: `ask.later:${KEY}` },
      ],
      learnMore: null,
    });
    expect(isDismissibleItemKey(KEY)).toBe(true);
  });

  it("follows the feature-offer switch and rests in Rest mode", () => {
    expect(resolve({})).toEqual(["bp_week_offer"]);
    expect(resolve({ restMode: true })).toEqual([]);
    expect(resolve({ enabledKinds: ["dose_window"] })).toEqual([]);
    expect(resolve({ enabledKinds: ["feature_offer"] })).toEqual([
      "bp_week_offer",
    ]);
  });
});
