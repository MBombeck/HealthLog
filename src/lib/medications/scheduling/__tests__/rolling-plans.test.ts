import { describe, expect, it } from "vitest";

import type { CanonicalSchedule } from "@/lib/medications/scheduling/recurrence";
import { clockAt } from "@/lib/medications/scheduling/planned-doses";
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
  over: {
    rollingIntervalDays?: number;
    scheduleType?: "PRN";
    daysOfWeek?: string;
  } = {},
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

  // Every row stands on the clock of Berlin; the person has moved since.
  describe.each([
    "Asia/Tokyo",
    "Australia/Sydney",
    "Asia/Dubai",
    "America/New_York",
    "America/Los_Angeles",
  ])("after a move to %s", (zone) => {
    const slot = at(8, "09:00");
    const anchorAfter = (
      evening: string,
      minutesLate: number,
      rows: PlanRow[],
    ) =>
      plansOf(
        [weekly, plan("daily", evening)],
        [
          first,
          // Automatic taking records every dose on its minute.
          ...[1, 2, 3, 4, 5, 6, 7, 8].map((d) =>
            take(
              new Date(+at(d, evening) + minutesLate * 60_000),
              at(d, evening),
            ),
          ),
          ...rows,
        ],
        [],
        zone,
      )?.get("weekly")?.anchor;

    it.each([
      ["21:00", 0],
      ["21:00", 3],
      ["19:00", 0],
      ["08:00", 0],
    ])("daily doses of %s, %i minutes late, stay daily", (evening, late) => {
      expect(anchorAfter(evening, late, [])).toEqual(at(1, "09:05"));
    });

    it.each([
      ["on its slot", take(at(8, "09:05"), slot)],
      ["on its minute", take(slot)],
      ["without its name", take(at(8, "09:10"))],
      ["without its name, early", take(at(8, "08:20"))],
    ])("the weekly dose taken before it %s stays taken", (_, row) => {
      expect(anchorAfter("21:00", 0, [row])).toEqual(row.takenAt);
    });

    it("the weekly dose on record twice stays taken", () => {
      const twice = [take(at(8, "09:10")), take(at(8, "09:10"))];
      expect(anchorAfter("21:00", 0, twice)).toEqual(at(8, "09:10"));
    });
  });

  it.each([
    ["Berlin to London", TZ, "Europe/London", "08:00", "09:00"],
    ["London to Berlin", "Europe/London", TZ, "09:00", "08:00"],
    ["Berlin to Athens", TZ, "Europe/Athens", "08:00", "07:00"],
    ["Berlin to Tokyo", TZ, "Asia/Tokyo", "08:00", "01:00"],
  ])(
    "keeps a weekly dose whose time is now the daily one's, %s",
    (_, from, to, dailyTime, weeklyTime) => {
      const berlin = (day: number, time: string) =>
        +at(day, time) + (from === TZ ? 0 : 3_600_000);
      const row = (day: number, time: string, late = 0) =>
        take(
          new Date(berlin(day, time) + late * 60_000),
          new Date(berlin(day, time)),
        );
      const schedules = [
        plan("daily", dailyTime),
        every(7, "weekly", weeklyTime),
      ];
      const days = [1, 2, 3, 4, 5, 6, 7].map((d) => row(d, dailyTime));
      const [before, taken] = [row(1, weeklyTime, 2), row(8, weeklyTime, 2)];
      const anchor = (rows: PlanRow[]) =>
        plansOf(schedules, rows, [], to)?.get("weekly")?.anchor;
      expect(anchor([before, ...days])).toEqual(before.takenAt);
      expect(anchor([before, ...days, row(8, dailyTime), taken])).toEqual(
        taken.takenAt,
      );
    },
  );

  it("leaves the first daily dose of the new time zone to the daily plan", () => {
    // 21:00 in Los Angeles, nine hours after the last one of Berlin.
    const rows = [1, 2, 3, 4, 5, 6, 7].map((d) => take(at(d, "21:00")));
    const there = new Date("2026-07-08T04:00:00Z");
    expect(
      plansOf(
        [weekly, daily],
        [first, ...rows, take(new Date(+there + 300_000), there)],
        [],
        "America/Los_Angeles",
      )?.get("weekly")?.anchor,
    ).toEqual(at(1, "09:05"));
  });

  // The one rule for a take that names no dose, whatever the other plan is.
  // Its dose before the weekly one, taken on its minute or open; the take; and
  // whether it is the weekly dose of the 8th, 09:00.
  const unnamed: [string, Date, "taken" | "open" | Date, Date, boolean][] = [
    ["both at breakfast", at(8, "08:00"), "taken", at(8, "08:10"), true],
    ["59 minutes ahead", at(8, "07:50"), "taken", at(8, "08:01"), true],
    ["61 minutes ahead", at(8, "07:50"), "taken", at(8, "07:59"), false],
    ["soon after the other", at(7, "21:00"), "taken", at(7, "22:00"), false],
    ["late that evening", at(7, "21:00"), "taken", at(7, "23:30"), false],
    ["before the middle", at(7, "21:00"), "taken", at(8, "02:55"), false],
    ["after the middle", at(7, "21:00"), "taken", at(8, "03:05"), true],
    // The planned time counts, not when the other dose was taken.
    [
      "the other taken early",
      at(7, "18:00"),
      at(7, "08:30"),
      at(7, "20:45"),
      false,
    ],
    [
      "early, before the middle",
      at(7, "18:00"),
      at(7, "12:00"),
      at(8, "01:20"),
      false,
    ],
    [
      "the other taken late",
      at(7, "18:00"),
      at(7, "20:30"),
      at(8, "02:00"),
      true,
    ],
    ["an hour past due", at(8, "08:00"), "taken", at(8, "09:59"), true],
    ["long overdue", at(8, "08:00"), "taken", at(8, "16:00"), true],
    ["the other one early", at(7, "21:00"), "open", at(7, "14:00"), false],
    ["the other one late", at(7, "21:00"), "open", at(8, "00:20"), false],
    ["the other tomorrow", at(8, "06:00"), "open", at(7, "22:00"), false],
    [
      "the other before the middle",
      at(7, "21:00"),
      "open",
      at(8, "02:55"),
      false,
    ],
    [
      "the other after the middle",
      at(7, "21:00"),
      "open",
      at(8, "03:05"),
      true,
    ],
    [
      "at breakfast, the other open",
      at(8, "08:00"),
      "open",
      at(8, "08:10"),
      false,
    ],
    [
      "at breakfast, itself nearer",
      at(8, "08:00"),
      "open",
      at(8, "08:40"),
      true,
    ],
    ["overdue, the other due", at(8, "10:00"), "open", at(8, "10:05"), false],
    [
      "overdue, the other hours off",
      at(8, "21:00"),
      "open",
      at(8, "16:00"),
      true,
    ],
  ];
  const clock = (slot: Date) => clockAt(slot, "Europe/Berlin");
  const daysBefore = (slot: Date, every: number, n: number) =>
    Array.from({ length: n }, (_, i) => +slot - (i + 1) * every * 86_400_000)
      .filter((t) => t >= +at(1, "00:00"))
      .map((t) => take(new Date(t)));
  const others = {
    "every day": { days: 1, of: (s: Date) => plan("other", clock(s)) },
    "every three days, counted": {
      days: 3,
      of: (s: Date) => every(3, "other", clock(s)),
    },
  };
  describe.each(Object.entries(others))("beside a plan %s", (_, other) => {
    it.each(unnamed)(
      "reads a take: %s",
      (_name, slot, state, when, isTheWeekly) => {
        const before = [
          first,
          ...daysBefore(slot, other.days, 8),
          ...(state === "open"
            ? []
            : [take(state === "taken" ? slot : state, slot)]),
        ];
        const weeklyAfter = (row: PlanRow) =>
          plansOf([weekly, other.of(slot)], [...before, row])?.get("weekly")
            ?.anchor;
        expect(weeklyAfter(take(when))).toEqual(
          isTheWeekly ? when : at(1, "09:05"),
        );
        // From Apple Health, before it is due, it can be the other one again.
        if (
          state === "taken" &&
          slot > at(8, "00:00") &&
          when < at(8, "09:00")
        ) {
          expect(weeklyAfter({ ...take(when), externalId: "health" })).toEqual(
            at(1, "09:05"),
          );
        }
      },
    );
  });

  it.each(unnamed)("two plans on fixed days keep their slots: %s", (...row) => {
    const [, slot, , when] = row;
    const fixed = plan("weekly", "09:00", { daysOfWeek: "3" });
    expect(
      plansOf([fixed, plan("other", clock(slot))], [take(slot), take(when)]),
    ).toBeUndefined();
  });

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

  it.each(
    ["Europe/London", "America/New_York"].flatMap((zone) =>
      [
        [3, 7],
        [7, 3],
      ].map(([early, late]) => [zone, early!, late!] as const),
    ),
  )(
    "gives each of two first doses to its plan after a move to %s (%s and %s days)",
    (zone, early, late) => {
      const eight = take(at(1, "08:00"));
      const nine = take(at(1, "09:00"));
      const plans = plansOf(
        [every(early, "eight", "08:00"), every(late, "nine", "09:00")],
        [eight, nine],
        [],
        zone,
      );
      expect(plans?.get("eight")?.takes).toEqual([eight.takenAt]);
      expect(plans?.get("nine")?.takes).toEqual([nine.takenAt]);
    },
  );

  it.each([
    [3, 7],
    [7, 3],
  ])(
    "counts both of two first doses on their day after a move to Athens (%s and %s days)",
    (early, late) => {
      // 09:00 of Berlin is 10:00 there, 08:00 is 09:00: which take is whose
      // cannot be told, but the next dates hang on the day alone.
      const plans = plansOf(
        [every(early, "eight", "08:00"), every(late, "nine", "09:00")],
        [take(at(1, "08:00")), take(at(1, "09:00"))],
        [],
        "Europe/Athens",
      );
      for (const id of ["eight", "nine"]) {
        const takes = plans?.get(id)?.takes ?? [];
        expect(takes).toHaveLength(1);
        expect(takes[0]!.toISOString().slice(0, 10)).toBe("2026-07-01");
        expect(plans?.get(id)?.anchor).toEqual(takes[0]);
      }
    },
  );

  describe("without a move, a forgotten tablet of 08:00 takes nothing", () => {
    const late = (day: number, time: string) =>
      take(new Date(+at(day, time) + 180_000), at(day, time));
    const nine = [1, 2, 3, 4].map((day) => late(day, "09:00"));
    const tablet = plan("tablet", "08:00");
    const daysOf = (schedules: CanonicalSchedule[], rows: PlanRow[]) =>
      plansOf(
        schedules,
        rows.toSorted((a, b) => +a.takenAt! - +b.takenAt!),
      )?.get("r")?.takes.length;

    it.each<[string, CanonicalSchedule]>([
      ["a tablet every day", tablet],
      ["one on Mondays", plan("tablet", "08:00", { daysOfWeek: "1" })],
      ["one at 21:00", plan("tablet", "21:00")],
    ])("from a plan of every day at 09:00 beside %s", (_, beside) => {
      expect(daysOf([every(1, "r", "09:00"), beside], nine)).toBe(4);
    });

    it("from it once the tablet was stopped", () => {
      const before = [late(1, "08:00"), late(2, "08:00")];
      expect(
        daysOf([every(1, "r", "09:00"), tablet], [...nine, ...before]),
      ).toBe(4);
    });

    it("from a weekly dose, with a take an hour later", () => {
      const rows = [late(1, "09:00"), late(8, "09:00"), take(at(8, "10:00"))];
      expect(daysOf([every(7, "r", "09:00"), tablet], rows)).toBe(2);
    });

    it.each([3, 7])(
      "from a weekly dose beside one every %s days at 10:00",
      (days) => {
        const rows = [
          ...[1, 8].map((day) => late(day, "09:00")),
          ...(days === 7 ? [1, 8] : [1, 4, 7]).map((day) => late(day, "10:00")),
        ];
        expect(
          daysOf(
            [every(7, "r", "09:00"), every(days, "q", "10:00"), tablet],
            rows,
          ),
        ).toBe(2);
      },
    );
  });

  it.each([2, 10, 25])(
    "gives a dose reported again %i minutes on to no other plan",
    (minutes) => {
      const taken = at(8, "08:02");
      const again = new Date(taken.getTime() + minutes * 60_000);
      const plans = plansOf(
        [every(7, "eight", "08:00"), weekly],
        [
          take(at(1, "08:00")),
          first,
          { ...take(taken, at(8, "08:00")), attributionSource: "USER_PIN" },
          { ...take(again, taken), externalId: "health" },
        ],
      );
      expect(plans?.get("eight")?.takes).toEqual([at(1, "08:00"), taken]);
      expect(plans?.get("weekly")?.takes).toEqual([at(1, "09:05")]);
    },
  );

  it("moves only the plan whose dose was skipped", () => {
    const rows = [first, skip(at(5, "21:00")), skip(at(8, "09:00"))];
    const anchor = plansOf([weekly, daily], rows)?.get("weekly")?.anchor;
    // Counted on from the skipped 8 July: the next one is on the 15th.
    expect(anchor).toEqual(at(8, "09:00"));
  });

  it("counts a take from before a change for the dose after it that it names", () => {
    const revisions = [
      {
        id: "r",
        validFrom: at(8, "05:00"),
        validUntil: at(8, "06:00"),
        payload: [every(7, "eight", "08:00"), every(14, "late", "20:00")],
      },
    ];
    const named = take(at(6, "05:06"), at(8, "09:00"));
    const plans = plansOf([every(14, "one", "09:00")], [named], revisions);
    expect(plans?.get("one")).toMatchObject({
      takes: [at(6, "05:06")],
      anchor: at(6, "05:06"),
    });
  });

  describe("keeps a dose answered early on its plan when that changes before it is due", () => {
    const revisions = [
      {
        id: "r",
        validFrom: at(1, "00:00"),
        validUntil: at(7, "21:30"),
        payload: [weekly, plan("daily", "20:00")],
      },
    ];
    it.each([
      ["nothing", "09:00", "20:00"],
      ["the other time", "09:00", "21:00"],
      ["its own time", "10:00", "20:00"],
      ["both, the other to its old time", "10:00", "09:00"],
      ["the other to its time", "09:00", "09:00"],
    ])("%s", (_, own, other) => {
      const after = [every(7, "weekly", own), plan("daily", other)];
      const early = take(at(7, "21:00"), at(8, "09:00"));
      expect(plansOf(after, [first, early], revisions)?.get("weekly")).toEqual({
        takes: [at(1, "09:05"), at(7, "21:00")],
        anchor: at(7, "21:00"),
        skipped: [],
      });
      const skipped = skip(at(8, "09:00"), at(7, "21:00"));
      expect(
        plansOf(after, [first, skipped], revisions)?.get("weekly")?.anchor,
      ).toEqual(at(8, own));
      // Tomorrow's tablet of the old plan is no weekly dose.
      const tablet = take(at(7, "21:00"), at(8, "20:00"));
      expect(
        plansOf(after, [first, tablet], revisions)?.get("weekly")?.takes,
      ).toEqual([at(1, "09:05")]);
    });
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
    // The dose of the 8th was open at the change and stays it, at the new time.
    expect(edited?.get("weekly")?.anchor).toEqual(
      new Date(at(8, "10:00").getTime() - 14 * 86_400_000),
    );
    expect(edited?.get("rev:r:0")?.takes).toEqual([at(1, "09:05")]);

    // Added on the 10th at noon: 9 o'clock of that day is before the plan.
    const added = plansOf([weekly, daily], [first], era([daily]));
    expect(added?.get("weekly")).toMatchObject({
      takes: [],
      anchor: at(4, "09:00"),
    });
  });
});
