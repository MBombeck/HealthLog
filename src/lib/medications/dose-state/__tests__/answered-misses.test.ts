import { describe, expect, it } from "vitest";

import { withoutAnsweredMisses } from "../ledger";

const TZ = "Europe/Berlin";
const row = (over: {
  at: string;
  takenAt?: string;
  skipped?: boolean;
  autoMissed?: boolean;
}) => ({
  scheduledFor: new Date(over.at),
  takenAt: over.takenAt ? new Date(over.takenAt) : null,
  skipped: over.skipped ?? false,
  autoMissed: over.autoMissed ?? false,
});
const take = (at: string) => row({ at, takenAt: at });
const miss = (at: string) => row({ at, autoMissed: true });
/** The misses left of `rows` on one plan every `days` days. */
const missesLeft = (days: number | null, rows: ReturnType<typeof row>[]) =>
  withoutAnsweredMisses(
    { schedules: [{ rollingIntervalDays: days }] },
    rows,
    TZ,
  )
    .filter((r) => r.autoMissed)
    .map((r) => r.scheduledFor.toISOString());

describe("a miss beside the take or skip that answered the dose", () => {
  const MISS = "2026-07-22T07:00:00.000Z";

  it.each([
    ["taken early the same day", 7, take("2026-07-22T05:05:00Z")],
    ["taken in the evening", 7, take("2026-07-22T19:39:00Z")],
    [
      "skipped the same day",
      7,
      row({ at: "2026-07-22T06:00:00Z", skipped: true }),
    ],
    ["taken the evening before", 7, take("2026-07-21T19:00:00Z")],
    ["daily, taken two hours late", 1, take("2026-07-22T09:00:00Z")],
  ])("is dropped: %s", (_name, days, answer) => {
    expect(missesLeft(days, [miss(MISS), answer])).toEqual([]);
  });

  it.each([
    ["taken three days late", 7, take("2026-07-25T07:00:00Z")],
    ["the dose before, a week ago", 7, take("2026-07-15T07:00:00Z")],
    [
      "daily, counted from last night's late take",
      1,
      take("2026-07-21T19:30:00Z"),
    ],
    ["on fixed days", null, take("2026-07-22T09:00:00Z")],
  ])("stays: %s", (_name, days, other) => {
    expect(missesLeft(days, [miss(MISS), other])).toEqual([MISS]);
  });

  it("stays when the take twenty minutes before is the one it is counted from", () => {
    // Daily at 00:10, taken at 23:50 local.
    const due = "2026-07-21T22:10:00.000Z";
    expect(missesLeft(1, [take("2026-07-21T21:50:00Z"), miss(due)])).toEqual([
      due,
    ]);
  });

  it("stays over the short night of summer time", () => {
    // Every two days at 00:00: 28 March 23:59 to 30 March 00:00 is 23 h 1 min.
    const due = "2026-03-29T22:00:00.000Z";
    expect(missesLeft(2, [take("2026-03-28T22:59:00Z"), miss(due)])).toEqual([
      due,
    ]);
  });

  it("keeps every miss of a row of missed doses", () => {
    const days = ["20", "21", "22"].map((d) => `2026-07-${d}T07:00:00.000Z`);
    expect(
      missesLeft(1, [...days.map(miss), take("2026-07-24T07:00:00Z")]),
    ).toEqual(days);
  });

  it("stays beside a plan on fixed days, whose take is no answer", () => {
    // Weekly at 9 and daily at 21: yesterday evening's dose was taken, this
    // evening's forgotten, the weekly one of the next morning too.
    const rows = [
      take("2026-07-21T19:00:00Z"),
      miss("2026-07-22T19:00:00.000Z"),
      miss("2026-07-22T07:00:00.000Z"),
      take("2026-07-23T06:50:00Z"),
    ];
    const kept = withoutAnsweredMisses(
      {
        schedules: [{ rollingIntervalDays: 7 }, { rollingIntervalDays: null }],
      },
      rows,
      TZ,
    );
    expect(kept).toEqual(rows);
  });

  it("stays where it lies in the time of an earlier plan on fixed days", () => {
    const rows = [take("2026-07-21T19:00:00Z"), miss(MISS)];
    const kept = (payload: unknown) =>
      withoutAnsweredMisses(
        {
          schedules: [{ rollingIntervalDays: 7 }],
          scheduleRevisions: [
            { validUntil: new Date("2026-07-25T00:00:00Z"), payload },
          ],
        },
        rows,
        TZ,
      );
    expect(kept([{ rollingIntervalDays: null }])).toEqual(rows);
    expect(kept([{ rollingIntervalDays: 14 }])).toHaveLength(1);
  });
});
