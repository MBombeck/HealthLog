import { describe, expect, it } from "vitest";

import type { CanonicalSchedule } from "@/lib/medications/scheduling/recurrence";
import {
  rollingPlansOf,
  type PlanRow,
} from "@/lib/medications/scheduling/rolling-plans";
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
} from "@/lib/medications/scheduling/worker-helpers";

const TZ = "Europe/Berlin";
/** A local time in July 2026, two hours ahead of UTC. */
const at = (day: number, time: string) =>
  new Date(
    Date.parse(`2026-07-${String(day).padStart(2, "0")}T${time}:00Z`) -
      7_200_000,
  );

const plan = (
  id: string,
  time: string,
  over: { rollingIntervalDays?: number; scheduleType?: "PRN" } = {},
): CanonicalSchedule =>
  buildCanonicalSchedule({
    id,
    windowStart: time,
    windowEnd: time,
    timesOfDay: [time],
    daysOfWeek: null,
    reminderGraceMinutes: null,
    rrule: null,
    rollingIntervalDays: null,
    ...over,
  });
const every = (days: number, id: string, time: string) =>
  plan(id, time, { rollingIntervalDays: days });

/** A take on the slot at `slot`, or on its own instant. */
const take = (when: Date, slot = when): PlanRow => ({
  scheduledFor: slot,
  takenAt: when,
  skipped: false,
});
const skip = (slot: Date, updatedAt = slot): PlanRow => ({
  scheduledFor: slot,
  takenAt: null,
  skipped: true,
  updatedAt,
});

const plansOf = (
  schedules: CanonicalSchedule[],
  rows: PlanRow[],
  revisions: Parameters<typeof rollingPlansOf>[0]["revisions"] = [],
  userTz = TZ,
) =>
  rollingPlansOf({
    schedules,
    revisions,
    rows,
    ctx: buildRecurrenceContext({
      medication: {
        id: "m",
        startsOn: null,
        endsOn: null,
        endedAt: null,
        oneShot: false,
        createdAt: at(1, "07:00"),
      },
      userTz,
      lastIntakeAt: null,
    }),
  });

const weekly = every(7, "weekly", "09:00");
const daily = plan("daily", "21:00");
const first = take(at(1, "09:05"), at(1, "09:00"));

describe("rollingPlansOf", () => {
  it("leaves a medication with one plan alone", () => {
    expect(plansOf([weekly], [first])).toBeUndefined();
    expect(plansOf([daily, plan("noon", "12:00")], [first])).toBeUndefined();
  });

  it("does not let the daily dose move the weekly one", () => {
    const evenings = [1, 2, 3, 4, 5, 6, 7].map((d) =>
      take(at(d, "20:20"), at(d, "21:00")),
    );
    const own = plansOf([weekly, daily], [first, ...evenings])?.get("weekly");
    expect(own).toMatchObject({
      takes: [at(1, "09:05")],
      anchor: at(1, "09:05"),
    });
  });

  it("gives a daily dose taken long after its time to the daily plan", () => {
    const morning = plan("daily", "08:00");
    const rows = [first, take(at(3, "14:00")), take(at(6, "14:00"))];
    expect(plansOf([weekly, morning], rows)?.get("weekly")?.anchor).toEqual(
      at(1, "09:05"),
    );
  });

  it.each([
    ["at breakfast", "08:00", at(8, "08:00"), at(8, "08:10"), true],
    ["59 minutes ahead", "07:50", at(8, "07:50"), at(8, "08:01"), true],
    ["61 minutes ahead", "07:50", at(8, "07:50"), at(8, "07:59"), false],
    ["the evening before", "21:00", at(7, "21:00"), at(7, "23:30"), false],
    ["hours ahead, nearer", "21:00", at(7, "21:00"), at(8, "05:00"), true],
  ])(
    "reads a take on no slot after another dose: %s",
    (_, time, daily, when, isTheWeekly) => {
      const anchor = (row: PlanRow) =>
        plansOf([weekly, plan("daily", time)], [first, take(daily), row])?.get(
          "weekly",
        )?.anchor;
      expect(anchor(take(when))).toEqual(isTheWeekly ? when : at(1, "09:05"));
      // From Apple Health it can be the dose before, a second time.
      if (time !== "21:00") {
        expect(anchor({ ...take(when), externalId: "health-1" })).toEqual(
          at(1, "09:05"),
        );
      }
    },
  );

  it("moves no plan by an extra dose far from any open one", () => {
    const rows = [first, take(at(3, "13:00"))];
    expect(plansOf([weekly, daily], rows)?.get("weekly")?.takes).toEqual([
      at(1, "09:05"),
    ]);
  });

  it.each([
    [
      "an extra dose, on the day the weekly one is due",
      { ...take(at(8, "08:00")), attributionSource: "USER_PIN" },
    ],
    ["last evening's daily dose, recorded at night", take(at(6, "02:30"))],
    ["a dose two days before the weekly one", take(at(6, "14:00"))],
  ])("does not move the weekly plan by %s", (_, row) => {
    const evenings = [1, 2, 3, 4].map((d) => take(at(d, "21:00")));
    for (const beside of [daily, plan("prn", "21:00", { scheduleType: "PRN" })])
      expect(
        plansOf([weekly, beside], [first, ...evenings, row])?.get("weekly")
          ?.anchor,
      ).toEqual(at(1, "09:05"));
  });

  it("keeps a dose recorded on the minute of its plan after a pause", () => {
    // Due on the 7th, in the pause; recorded on the 10th.
    const third = every(3, "third", "18:00");
    const resumed = at(10, "18:00");
    const plans = plansOf(
      [weekly, third],
      [first, take(at(4, "18:00")), take(resumed)],
    );
    expect(plans?.get("third")?.anchor).toEqual(resumed);
    expect(plans?.get("weekly")?.anchor).toEqual(at(1, "09:05"));
    // Released from its dose by the person, it moves none.
    const pinned = plansOf(
      [weekly, third],
      [
        first,
        take(at(4, "18:00")),
        { ...take(resumed), attributionSource: "USER_PIN" },
      ],
    );
    expect(pinned?.get("third")?.anchor).toEqual(at(4, "18:00"));
    expect(pinned?.get("weekly")?.anchor).toEqual(at(1, "09:05"));
  });

  it.each([
    ["before it is due, a dose of that day nearer", "21:00", at(7, "14:00"), 0],
    ["before it is due, tomorrow's nearer", "06:00", at(7, "22:00"), 0],
    ["before it is due, the other a little nearer", "21:00", at(8, "02:55"), 0],
    ["before it is due, itself a little nearer", "21:00", at(8, "03:05"), 1],
    ["overdue, a dose just due nearer", "10:00", at(8, "10:05"), 0],
    ["overdue, the other hours off", "21:00", at(8, "16:00"), 1],
  ])("reads a take on no slot by its time: %s", (_, time, when, weeklyOne) => {
    const beside = plan("daily", time);
    const rows = [1, 2, 3, 4, 5, 6, 7]
      .map((d) => at(d, time))
      .filter((slot) => slot < when && slot < at(7, "20:00"))
      .map((slot) => take(slot));
    expect(
      plansOf([weekly, beside], [first, ...rows, take(when)])?.get("weekly")
        ?.anchor,
    ).toEqual(weeklyOne ? when : at(1, "09:05"));
  });

  it.each([
    ["one plan counted from the last dose", daily],
    ["two of them", every(3, "third", "18:00")],
  ])("counts a dose named and taken on its minute, with %s", (_, beside) => {
    const pin = { ...take(at(8, "09:00")), attributionSource: "USER_PIN" };
    expect(
      plansOf([weekly, beside], [first, pin])?.get("weekly")?.anchor,
    ).toEqual(at(8, "09:00"));
  });

  it.each(["America/New_York", "Asia/Tokyo", "Pacific/Auckland"])(
    "keeps each plan its takes after a move to %s",
    (zone) => {
      const evenings = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) =>
        take(at(d, "21:05"), at(d, "21:00")),
      );
      const second = take(at(8, "09:20"), at(8, "09:00"));
      const rows = [take(at(1, "09:05"), at(1, "09:00")), ...evenings];
      const anchorOf = (some: PlanRow[]) =>
        plansOf([weekly, daily], some, [], zone)?.get("weekly")?.anchor;
      expect(anchorOf(rows)).toEqual(at(1, "09:05"));
      expect(anchorOf([...rows, second])).toEqual(at(8, "09:20"));
    },
  );

  it("answers both plans where they share the slot", () => {
    const same = plan("daily", "09:00");
    const both = take(at(8, "09:10"), at(8, "09:00"));
    expect(
      plansOf([weekly, same], [first, both])?.get("weekly")?.anchor,
    ).toEqual(both.takenAt);
    const next = take(at(3, "09:10"), at(3, "09:00"));
    expect(
      plansOf([weekly, same], [first, next])?.get("weekly")?.anchor,
    ).toEqual(at(1, "09:05"));
  });

  it("gives a take to one of two plans counted from the last dose", () => {
    const fortnight = every(14, "fortnight", "21:00");
    const plans = plansOf(
      [weekly, fortnight],
      [take(at(1, "09:20")), take(at(1, "21:10")), take(at(8, "09:00"))],
    );
    expect(plans?.get("weekly")?.takes).toEqual([
      at(1, "09:20"),
      at(8, "09:00"),
    ]);
    expect(plans?.get("fortnight")?.takes).toEqual([at(1, "21:10")]);
  });

  it("moves only the plan whose dose was skipped", () => {
    const rows = [first, skip(at(5, "21:00")), skip(at(8, "09:00"))];
    const anchor = plansOf([weekly, daily], rows)?.get("weekly")?.anchor;
    // Counted on from the skipped 8 July: the next one is on the 15th.
    expect(anchor).toEqual(at(8, "09:00"));
  });

  it("keeps a plan itself through an edit, and starts a new one with it", () => {
    const era = (payload: unknown) => [
      {
        id: "r",
        validFrom: at(1, "07:00"),
        validUntil: at(10, "12:00"),
        payload,
      },
    ];
    const edited = plansOf(
      [every(14, "weekly", "10:00"), daily],
      [first],
      era([weekly, daily]),
    );
    expect(edited?.get("weekly")?.anchor).toEqual(at(1, "09:05"));
    expect(edited?.get("rev:r:0")?.takes).toEqual([at(1, "09:05")]);

    // Added on the 10th at noon: 9 o'clock of that day is before the plan.
    const added = plansOf([weekly, daily], [first], era([daily]));
    expect(added?.get("weekly")).toMatchObject({
      takes: [],
      anchor: at(4, "09:00"),
    });
  });
});
