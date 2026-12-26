import { describe, expect, it } from "vitest";

import {
  bpWeekStartDay,
  computeBpHomeWeek,
  type BpHomeWeekFacts,
  type BpHomeWeekView,
  type BpWeekRow,
} from "@/lib/bp-home-week/rule";

const TZ = "Europe/Berlin";

const WEEK: BpHomeWeekFacts = {
  id: "week-1",
  startDay: "2027-01-04",
  plannedDays: 7,
  timeZone: TZ,
  zoneChanges: [],
  morningHour: 7,
  eveningHour: 20,
  reminders: true,
  cancelledAt: null,
};

/** The default source order for blood pressure, best first. */
const LADDER = ["WITHINGS", "APPLE_HEALTH", "HEALTH_CONNECT", "MANUAL"];

let seq = 0;
type Over = Partial<Omit<BpWeekRow, "id" | "type" | "value" | "measuredAt">> & {
  pulse?: number;
};

/** One reading as the two rows it is stored as, at an ISO instant. */
function reading(at: string, sys = 128, dia = 82, over: Over = {}) {
  const { pulse, ...rest } = over;
  const id = `r${String(++seq).padStart(4, "0")}`;
  const rank = LADDER.indexOf(rest.source ?? "APPLE_HEALTH");
  const base = {
    source: "APPLE_HEALTH",
    sourceRank: rank < 0 ? 90 : rank,
    deviceType: null,
    recordingMethod: null,
    timeZone: null,
    measuredAt: new Date(at),
    ...rest,
  };
  return {
    id,
    pulse,
    rows: [
      { ...base, id, type: "BLOOD_PRESSURE_SYS" as const, value: sys },
      {
        ...base,
        id: `${id}d`,
        type: "BLOOD_PRESSURE_DIA" as const,
        value: dia,
      },
    ],
  };
}

function compute(
  readings: Array<ReturnType<typeof reading>>,
  now: string,
  week: Partial<BpHomeWeekFacts> = {},
  extra: {
    rows?: BpWeekRow[];
    referenceApplies?: boolean;
    newerBegun?: boolean;
    profileZone?: string;
  } = {},
): BpHomeWeekView {
  return computeBpHomeWeek({
    week: { ...WEEK, ...week },
    rows: [...readings.flatMap((r) => r.rows), ...(extra.rows ?? [])],
    pulseBySystolicId: new Map(
      readings.flatMap((r) =>
        r.pulse === undefined ? [] : [[r.id, r.pulse] as const],
      ),
    ),
    now: new Date(now),
    profileZone: extra.profileZone ?? week.timeZone ?? TZ,
    referenceApplies: extra.referenceApplies ?? true,
    newerBegun: extra.newerBegun ?? false,
  });
}

/** Berlin is UTC+1 in January. */
const AFTER = "2027-01-20T12:00:00Z";

/** The morning of day 2 (5 January), local clock `HH:mm:ss`. */
const day2 = (clock: string) => `2027-01-05T${clock}+01:00`;
const slot = (view: BpHomeWeekView, day = 2) => view.days[day - 1].morning;
const outcome = (view: BpHomeWeekView, day = 2) =>
  slot(view, day).readings.map((r) => r.reason ?? r.counted);

describe("which readings of a window count", () => {
  it("two readings a minute or more apart both count", () => {
    const view = compute(
      [reading(day2("07:00:00")), reading(day2("07:01:30"))],
      AFTER,
    );
    expect(outcome(view)).toEqual([true, true]);
    expect(slot(view).state).toBe("complete");
    expect(view.progress).toEqual({ countedReadings: 2, plannedReadings: 24 });
  });

  it("a reading too soon after the first is passed over for the next", () => {
    const view = compute(
      [
        reading(day2("07:00:00")),
        reading(day2("07:00:20")),
        reading(day2("07:02:00")),
      ],
      AFTER,
    );
    expect(outcome(view)).toEqual([true, "too_close", true]);
  });

  it("a third reading is extra", () => {
    const view = compute(
      ["07:00:00", "07:02:00", "07:04:00"].map((c) => reading(day2(c))),
      AFTER,
    );
    expect(outcome(view)).toEqual([true, true, "extra"]);
  });

  it("a lone early reading gives way to the first real pair", () => {
    const view = compute(
      ["07:00:00", "09:00:00", "09:02:00"].map((c) => reading(day2(c))),
      AFTER,
    );
    expect(outcome(view)).toEqual(["outside_pair", true, true]);
  });

  it("two readings twelve minutes apart are no pair", () => {
    const view = compute(
      ["07:00:00", "07:12:00"].map((c) => reading(day2(c))),
      AFTER,
    );
    expect(outcome(view)).toEqual(["outside_pair", "outside_pair"]);
    expect(slot(view).state).toBe("missed");
  });

  it("the bounds are 45 seconds and 10 minutes, both inclusive", () => {
    const at = (second: string) =>
      outcome(
        compute([reading(day2("07:00:00")), reading(day2(second))], AFTER),
      );
    expect(at("07:00:44")).toEqual(["outside_pair", "outside_pair"]);
    expect(at("07:00:45")).toEqual([true, true]);
    expect(at("07:10:00")).toEqual([true, true]);
    expect(at("07:10:01")).toEqual(["outside_pair", "outside_pair"]);
  });

  it.each([
    ["MANUAL source", { source: "MANUAL" }],
    ["TELEGRAM source", { source: "TELEGRAM" }],
    ["MCP source", { source: "MCP" }],
    ["recordingMethod MANUAL", { recordingMethod: "MANUAL" }],
  ])("typed-in readings have no minimum distance (%s)", (_name, over) => {
    const view = compute(
      [
        reading("2027-01-05T21:10:00+01:00", 120, 80, over),
        reading("2027-01-05T21:10:15+01:00", 122, 81, over),
      ],
      AFTER,
    );
    expect(view.days[1].evening.readings.map((r) => r.counted)).toEqual([
      true,
      true,
    ]);
  });

  it("one typed-in reading of the two is enough, and ten minutes still hold", () => {
    const manual = { recordingMethod: "MANUAL" };
    expect(
      outcome(
        compute(
          [
            reading(day2("07:00:00")),
            reading(day2("07:00:10"), 120, 80, manual),
          ],
          AFTER,
        ),
      ),
    ).toEqual([true, true]);
    expect(
      outcome(
        compute(
          [
            reading(day2("07:00:00"), 120, 80, manual),
            reading(day2("07:11:00"), 120, 80, manual),
          ],
          AFTER,
        ),
      ),
    ).toEqual(["outside_pair", "outside_pair"]);
  });

  it("a wrist, band or ring device never counts, and says why first", () => {
    for (const deviceType of ["watch", "band", "ring"]) {
      const view = compute(
        [
          reading(day2("07:00:00"), 120, 80, { deviceType }),
          reading(day2("07:02:00"), 120, 80, { deviceType }),
        ],
        AFTER,
      );
      expect(outcome(view)).toEqual(["cuffless", "cuffless"]);
      expect(slot(view).state).toBe("missed");
    }
  });

  it("a device value typed in by hand counts, on whatever it was typed", () => {
    for (const over of [
      { source: "MANUAL" },
      { source: "APPLE_HEALTH", recordingMethod: "MANUAL" },
    ]) {
      const view = compute(
        [
          reading(day2("07:00:00"), 120, 80, { ...over, deviceType: "watch" }),
          reading(day2("07:00:10"), 122, 81, { ...over, deviceType: "watch" }),
        ],
        AFTER,
      );
      expect(outcome(view)).toEqual([true, true]);
    }
  });

  it.each(["unknown", "other", "phone", null])(
    "a device named %s is taken for a cuff",
    (deviceType) => {
      const over = { deviceType };
      const view = compute(
        [
          reading(day2("07:00:00"), 120, 80, over),
          reading(day2("07:02:00"), 122, 81, over),
        ],
        AFTER,
      );
      expect(outcome(view)).toEqual([true, true]);
    },
  );

  describe("one source a window", () => {
    const typed = { source: "MANUAL" };
    const withings = { source: "WITHINGS" };
    const evening = (clock: string) => `2027-01-05T${clock}+01:00`;
    const night = (view: BpHomeWeekView) =>
      view.days[1].evening.readings.map((r) => r.reason ?? r.counted);

    it("a synced cuff in the morning and typed readings in the evening give four", () => {
      const view = compute(
        [
          reading(day2("07:00:00")),
          reading(day2("07:02:00")),
          reading(evening("19:30:00"), 124, 78, typed),
          reading(evening("19:32:00"), 122, 77, typed),
        ],
        evening("20:06:00"),
      );
      expect(outcome(view)).toEqual([true, true]);
      expect(night(view)).toEqual([true, true]);
      expect(view.days[1].evening.state).toBe("complete");
      expect(view.progress.countedReadings).toBe(4);
    });

    it("the first typed reading of the evening waits for its second", () => {
      const view = compute(
        [
          reading(day2("07:00:00")),
          reading(day2("07:02:00")),
          reading(evening("19:30:00"), 124, 78, typed),
        ],
        evening("19:31:00"),
      );
      expect(view.days[1].evening.state).toBe("one");
      expect(view.nextStep?.slot).toBe("evening");
    });

    it("a pair across the change of the UTC day stays one pair", () => {
      // 00:59 and 01:01 in Berlin are two UTC days; the second day's morning
      // belongs to another source.
      const view = compute(
        [
          reading("2027-01-06T00:59:00+01:00", 124, 78, typed),
          reading("2027-01-06T01:01:00+01:00", 122, 77, typed),
          reading("2027-01-06T07:00:00+01:00"),
          reading("2027-01-06T07:02:00+01:00"),
        ],
        AFTER,
      );
      expect(night(view)).toEqual([true, true]);
      expect(outcome(view, 3)).toEqual([true, true]);
    });

    it("of two sources with a pair the better ranked one counts", () => {
      const view = compute(
        [
          reading(day2("07:00:00")),
          reading(day2("07:00:30"), 121, 79, withings),
          reading(day2("07:02:00")),
          reading(day2("07:02:30"), 122, 80, withings),
        ],
        AFTER,
      );
      expect(outcome(view)).toEqual(["duplicate", true, "duplicate", true]);
    });

    it("a source without a pair gives way to one that has it, whatever its rank", () => {
      const view = compute(
        [
          reading(day2("07:00:00"), 140, 90, withings),
          reading(day2("07:00:50")),
          reading(day2("07:02:00")),
        ],
        AFTER,
      );
      expect(outcome(view)).toEqual(["duplicate", true, true]);
    });

    it("without a pair the source that waits for its second goes first", () => {
      const rows = [
        reading(day2("07:00:00"), 140, 90, withings),
        reading(day2("09:00:00"), 124, 78, typed),
      ];
      const waiting = compute(rows, day2("09:01:00"));
      expect(slot(waiting).state).toBe("one");
      expect(waiting.nextStep?.slot).toBe("morning");
      expect(slot(waiting).readings.map((r) => r.reason)).toEqual([
        "duplicate",
        undefined,
      ]);
      // Once nothing waits any more, the better ranked source stands.
      expect(outcome(compute(rows, AFTER))).toEqual([
        "outside_pair",
        "duplicate",
      ]);
    });

    it("sources of one rank are told apart by name, not by order", () => {
      const a = { source: "EXTERNAL" };
      const b = { source: "IMPORT" };
      const view = compute(
        [
          reading(day2("07:00:00"), 120, 80, b),
          reading(day2("07:00:10"), 121, 80, a),
          reading(day2("07:02:00"), 120, 80, b),
          reading(day2("07:02:10"), 121, 80, a),
        ],
        AFTER,
      );
      expect(outcome(view)).toEqual(["duplicate", true, "duplicate", true]);
    });

    it("a wristband never takes the window from a cuff", () => {
      const view = compute(
        [
          reading(day2("07:00:00"), 150, 95, {
            ...withings,
            deviceType: "band",
          }),
          reading(day2("07:01:00"), 150, 95, {
            ...withings,
            deviceType: "band",
          }),
          reading(day2("07:03:00")),
          reading(day2("07:04:30")),
        ],
        AFTER,
      );
      expect(outcome(view)).toEqual(["cuffless", "cuffless", true, true]);
    });
  });

  it("the reasons rank: cuffless, duplicate, then day one", () => {
    const at = (clock: string) => `2027-01-04T${clock}+01:00`;
    const view = compute(
      [
        reading(at("07:00:00"), 120, 80, {
          deviceType: "watch",
          source: "WITHINGS",
        }),
        reading(at("07:01:00"), 120, 80, { source: "MANUAL" }),
        reading(at("07:02:00")),
        reading(at("07:03:00")),
      ],
      AFTER,
    );
    expect(outcome(view, 1)).toEqual([
      "cuffless",
      "duplicate",
      "day_one",
      "day_one",
    ]);
  });

  it("day one runs as any day and counts nothing", () => {
    const view = compute(
      ["07:00:00", "07:02:00"].map((c) => reading(`2027-01-04T${c}+01:00`)),
      "2027-01-04T06:10:00Z",
    );
    expect(slot(view, 1).state).toBe("complete");
    expect(view.progress.countedReadings).toBe(0);
    expect(view.dayIndexToday).toBe(1);
  });

  it("midday readings are not part of the week", () => {
    const view = compute(
      ["12:00:00", "17:59:00"].map((c) => reading(day2(c))),
      AFTER,
    );
    expect(view.days[1].morning.readings).toEqual([]);
    expect(view.days[1].evening.readings).toEqual([]);
  });

  it("a systolic without its diastolic is no reading, and a diastolic is used once", () => {
    const two = reading(day2("07:00:00"), 128, 82);
    const lone = reading(day2("07:02:00"), 130, 84);
    const view = compute([two], AFTER, {}, { rows: [lone.rows[0]] });
    expect(slot(view).readings).toHaveLength(1);
    expect(slot(view).readings[0]).toMatchObject({
      measurementId: two.id,
      systolic: 128,
      diastolic: 82,
    });
  });

  it("each systolic takes its nearest diastolic, not the first one free", () => {
    const at = (clock: string) => new Date(day2(clock));
    const row = (
      id: string,
      type: BpWeekRow["type"],
      value: number,
      clock: string,
    ): BpWeekRow => ({
      id,
      type,
      value,
      measuredAt: at(clock),
      source: "WITHINGS",
      sourceRank: 0,
      deviceType: null,
      recordingMethod: null,
      timeZone: null,
    });
    const view = compute(
      [],
      AFTER,
      {},
      {
        rows: [
          row("s1", "BLOOD_PRESSURE_SYS", 130, "07:00:00"),
          row("s2", "BLOOD_PRESSURE_SYS", 120, "07:02:00"),
          row("d1", "BLOOD_PRESSURE_DIA", 85, "07:00:02"),
          row("d2", "BLOOD_PRESSURE_DIA", 75, "07:02:02"),
        ],
      },
    );
    expect(slot(view).readings.map((r) => [r.systolic, r.diastolic])).toEqual([
      [130, 85],
      [120, 75],
    ]);
  });

  it("an orphaned systolic does not take the diastolic of the reading after it", () => {
    const orphan = reading(day2("07:00:00"), 170, 99);
    const whole = reading(day2("07:02:00"), 128, 82);
    const view = compute([whole], AFTER, {}, { rows: [orphan.rows[0]] });
    expect(slot(view).readings.map((r) => r.measurementId)).toEqual([whole.id]);
  });

  it("a cuff's systolic never takes a watch's diastolic of the same source", () => {
    const cuff = reading(day2("07:00:00"), 128, 82);
    const watch = reading(day2("07:00:10"), 118, 72, { deviceType: "watch" });
    const view = compute(
      [],
      AFTER,
      {},
      { rows: [cuff.rows[0], watch.rows[1]] },
    );
    expect(slot(view).readings).toEqual([]);
  });

  it("serves at most twenty readings a window and keeps the pair among them", () => {
    const lone = Array.from({ length: 22 }, (_, i) =>
      reading(
        new Date(Date.parse(day2("04:00:00")) + i * 11 * 60_000).toISOString(),
      ),
    );
    const pair = [reading(day2("11:00:00")), reading(day2("11:01:30"))];
    const view = compute([...lone, ...pair], AFTER);
    const served = slot(view).readings;
    expect(served).toHaveLength(20);
    expect(served.filter((r) => r.counted).map((r) => r.measurementId)).toEqual(
      pair.map((r) => r.id),
    );
    expect(served.map((r) => r.at)).toEqual(
      [...served.map((r) => r.at)].sort(),
    );
  });
});

describe("the window while it runs", () => {
  const first = () => [reading(day2("07:00:00"))];

  it("one reading waits for its second and names when", () => {
    const view = compute(first(), day2("07:05:00"));
    expect(slot(view).state).toBe("one");
    expect(slot(view).readings[0].counted).toBe(false);
    expect("reason" in slot(view).readings[0]).toBe(false);
    expect(view.nextStep).toEqual({
      kind: "second_reading",
      slot: "morning",
      after: new Date(day2("07:01:00")).toISOString(),
      until: new Date(day2("07:10:00")).toISOString(),
    });
  });

  it("after ten minutes it waits no longer and the window is open again", () => {
    const view = compute(first(), day2("07:15:00"));
    expect(outcome(view)).toEqual(["outside_pair"]);
    expect(slot(view).state).toBe("open");
    expect("nextStep" in view).toBe(false);
  });

  it("the hint ends with the window", () => {
    const view = compute([reading(day2("11:55:00"))], day2("11:56:00"));
    expect(view.nextStep?.until).toBe(new Date(day2("12:00:00")).toISOString());
    expect(
      slot(compute([reading(day2("11:55:00"))], day2("12:00:00"))).state,
    ).toBe("missed");
  });

  it("a second taken too early is named so while the first still waits", () => {
    const view = compute(
      [...first(), reading(day2("07:00:20"))],
      day2("07:00:40"),
    );
    const [a, b] = slot(view).readings;
    expect("reason" in a).toBe(false);
    expect(b.reason).toBe("too_close");
    expect(slot(view).state).toBe("one");
  });

  it("day one asks for its second reading too", () => {
    const view = compute(
      [reading("2027-01-04T20:00:00+01:00")],
      "2027-01-04T20:02:00+01:00",
    );
    expect(view.days[0].evening.state).toBe("one");
    expect(view.days[0].evening.readings[0].reason).toBe("day_one");
    expect(view.nextStep?.slot).toBe("evening");
  });

  it("walks upcoming, open and missed by the clock", () => {
    const at = (clock: string) => {
      const day = compute([], day2(clock)).days[1];
      return [day.morning.state, day.evening.state];
    };
    expect(at("03:59:00")).toEqual(["upcoming", "upcoming"]);
    expect(at("04:00:00")).toEqual(["open", "upcoming"]);
    expect(at("12:00:00")).toEqual(["missed", "upcoming"]);
    expect(at("18:00:00")).toEqual(["missed", "open"]);
  });

  it("a reading that arrives late turns a missed window complete", () => {
    expect(slot(compute([], AFTER)).state).toBe("missed");
    expect(
      slot(
        compute([reading(day2("07:00:00")), reading(day2("07:01:00"))], AFTER),
      ).state,
    ).toBe("complete");
  });
});

describe("the day a reading belongs to", () => {
  it("a reading after midnight is the evening before", () => {
    const view = compute(
      [
        reading("2027-01-06T01:00:00+01:00"),
        reading("2027-01-06T01:02:00+01:00"),
      ],
      AFTER,
    );
    expect(view.days[1].evening.state).toBe("complete");
    expect(view.days[2].evening.readings).toEqual([]);
  });

  it("the reading's own zone decides its day and window", () => {
    // 07:00 in New York is 13:00 in Berlin, which is no window there.
    const own = { timeZone: "America/New_York" };
    const view = compute(
      [
        reading("2027-01-06T07:00:00-05:00", 120, 80, own),
        reading("2027-01-06T07:02:00-05:00", 120, 80, own),
      ],
      AFTER,
    );
    expect(view.days[2].morning.state).toBe("complete");
  });

  it("a reading without a zone is read in the one the profile had when it was taken", () => {
    const moved = new Date("2027-01-06T12:00:00Z");
    const zoneChanges = [
      { at: moved, timeZone: "America/New_York" },
      { at: new Date("2027-01-08T12:00:00Z"), timeZone: TZ },
    ];
    const parts = (at: string) => {
      const view = compute([reading(at)], AFTER, { zoneChanges });
      return view.days.flatMap((d) => [
        ...(d.morning.readings.length ? [`${d.dayIndex} morning`] : []),
        ...(d.evening.readings.length ? [`${d.dayIndex} evening`] : []),
      ]);
    };
    // 07:00 at home the day before; 07:00 there; 07:00 back home.
    expect(parts("2027-01-05T07:00:00+01:00")).toEqual(["2 morning"]);
    expect(parts("2027-01-07T07:00:00-05:00")).toEqual(["4 morning"]);
    expect(parts("2027-01-09T07:00:00+01:00")).toEqual(["6 morning"]);
    // 12:59 in Berlin is midday, 07:00 in New York the morning.
    expect(parts(new Date(moved.getTime() - 1).toISOString())).toEqual([]);
    expect(parts(moved.toISOString())).toEqual(["3 morning"]);
  });

  it("what is due now follows the profile's zone, a cancelled week its own", () => {
    // 06:30 on day 3 in New York, 12:30 in Berlin.
    const now = "2027-01-06T06:30:00-05:00";
    const away = { profileZone: "America/New_York" };
    const view = compute([], now, {}, away);
    expect(view.days[2].morning.state).toBe("open");
    expect(view.dayIndexToday).toBe(3);
    expect(compute([], now).days[2].morning.state).toBe("missed");
    // Day 7 ends at 04:00 there, six hours after it ends at home.
    const night = "2027-01-11T03:59:00-05:00";
    expect(compute([], night).status).toBe("completed");
    expect(compute([], night, {}, away)).toMatchObject({
      status: "active",
      dayIndexToday: 7,
    });
    const ended = { cancelledAt: new Date(now) };
    expect(compute([], AFTER, ended, away)).toEqual(compute([], AFTER, ended));
  });

  it("a traveller's first reading waits by the clock it was taken on", () => {
    const own = { timeZone: "America/New_York" };
    const view = compute(
      [reading("2027-01-06T07:00:00-05:00", 120, 80, own)],
      "2027-01-06T07:03:00-05:00",
    );
    expect(view.days[2].morning.state).toBe("one");
    expect(view.nextStep?.until).toBe(
      new Date("2027-01-06T07:10:00-05:00").toISOString(),
    );
  });

  it.each([
    // Clocks go forward in the night of day 3: 28 March 2027.
    ["spring", "2027-03-25", "2027-03-28", "+01:00", "+02:00"],
    // And back in the night of 31 October 2027.
    ["autumn", "2027-10-28", "2027-10-31", "+02:00", "+01:00"],
  ])(
    "keeps the clock hours over the %s change",
    (_name, startDay, changeDay, before, after) => {
      const eve = new Date(`${changeDay}T12:00:00Z`);
      eve.setUTCDate(eve.getUTCDate() - 1);
      const eveKey = eve.toISOString().slice(0, 10);
      const at = (now: string) => compute([], now, { startDay });
      // The evening before the change still runs at 03:59 of the new clock
      // and is over at 04:00, when the next morning opens.
      const late = at(`${changeDay}T03:59:00${after}`);
      expect(late.days[2].evening.state).toBe("open");
      expect(late.days[3].morning.state).toBe("upcoming");
      const open = at(`${changeDay}T04:00:00${after}`);
      expect(open.days[2].evening.state).toBe("missed");
      expect(open.days[3].morning.state).toBe("open");
      expect(at(`${eveKey}T17:59:00${before}`).days[2].evening.state).toBe(
        "upcoming",
      );
      expect(at(`${eveKey}T18:00:00${before}`).days[2].evening.state).toBe(
        "open",
      );
    },
  );
});

/** Three counting days: the check values of the contract. */
const MORNINGS = [
  [128, 82],
  [126, 80],
  [130, 84],
  [127, 82],
  [129, 83],
  [126, 81],
] as const;
const EVENINGS = [
  [124, 78],
  [122, 78],
  [125, 79],
  [123, 77],
  [121, 76],
  [123, 78],
] as const;

function threeDays(pulse?: number) {
  const out: Array<ReturnType<typeof reading>> = [];
  const over = pulse === undefined ? {} : { pulse };
  for (let d = 0; d < 3; d += 1) {
    const day = `2027-01-0${5 + d}`;
    for (let i = 0; i < 2; i += 1) {
      const [ms, md] = MORNINGS[d * 2 + i];
      const [es, ed] = EVENINGS[d * 2 + i];
      out.push(reading(`${day}T07:0${i * 2}:00+01:00`, ms, md, over));
      out.push(reading(`${day}T20:0${i * 2}:00+01:00`, es, ed, over));
    }
  }
  return out;
}

describe("the means", () => {
  it("morning, evening and overall, rounded once at the end", () => {
    const view = compute(threeDays(64), "2027-01-08T05:00:00Z");
    expect(view.status).toBe("active");
    expect(view.summary).toEqual({
      morning: { count: 6, systolic: 128, diastolic: 82 },
      evening: { count: 6, systolic: 123, diastolic: 78 },
      overall: { count: 12, systolic: 125, diastolic: 80 },
      pulse: 64,
      minReadings: 12,
      minPartReadings: 6,
      reference: {
        systolic: 135,
        diastolic: 85,
        citationId: "esh-2021-hbpm-position",
      },
    });
  });

  it("averages the stored values, not their rounded display", () => {
    const readings = threeDays().map((r) => ({
      ...r,
      rows: r.rows.map((row) => ({ ...row, value: 120.4 })),
    }));
    const view = compute(readings, AFTER);
    expect(view.summary.overall.systolic).toBe(120);
    expect(view.days[1].morning.readings[0].systolic).toBe(120);
    const half = readings.map((r, i) => ({
      ...r,
      rows: r.rows.map((row) => ({ ...row, value: i % 2 ? 120.4 : 120.7 })),
    }));
    // Rounded readings would average 120.5 and show 121 all the same; the
    // stored ones average 120.55.
    expect(compute(half, AFTER).summary.overall.systolic).toBe(121);
  });

  it("says not enough by leaving the values out, never a mean", () => {
    const view = compute(threeDays().slice(0, 2), AFTER);
    expect(view.summary).toEqual({
      morning: { count: 0 },
      evening: { count: 0 },
      overall: { count: 0 },
      minReadings: 12,
      minPartReadings: 6,
    });
    const first = compute(threeDays().slice(0, 4), AFTER);
    expect(first.summary.overall).toEqual({ count: 4 });
  });

  it("twelve readings are not enough when one part lacks its six", () => {
    const morningsOnly: Array<ReturnType<typeof reading>> = [];
    for (let d = 5; d <= 10; d += 1) {
      const day = `2027-01-${String(d).padStart(2, "0")}`;
      if (d <= 8) {
        morningsOnly.push(
          reading(`${day}T07:00:00+01:00`),
          reading(`${day}T07:02:00+01:00`),
        );
      } else {
        morningsOnly.push(
          reading(`${day}T20:00:00+01:00`),
          reading(`${day}T20:02:00+01:00`),
        );
      }
    }
    const view = compute(morningsOnly, AFTER);
    expect(view.progress.countedReadings).toBe(12);
    expect(view.summary.morning).toMatchObject({ count: 8, systolic: 128 });
    expect(view.summary.evening).toEqual({ count: 4 });
    expect(view.summary.overall).toEqual({ count: 12 });
    expect("reference" in view.summary).toBe(false);
  });

  it("the reference stays away where the paper names another yardstick", () => {
    const view = compute(threeDays(), AFTER, {}, { referenceApplies: false });
    expect(view.summary.overall.systolic).toBe(125);
    expect("reference" in view.summary).toBe(false);
  });

  it("shows a pulse only when twelve counted readings carry one", () => {
    const readings = threeDays(64);
    readings[0].pulse = undefined;
    expect("pulse" in compute(readings, AFTER).summary).toBe(false);
  });
});

describe("the state of the week", () => {
  it("is active before it starts, without a day of today", () => {
    const view = compute([], "2027-01-03T18:00:00Z");
    expect(view.status).toBe("active");
    expect("dayIndexToday" in view).toBe(false);
    expect(view.startDay).toBe("2027-01-04");
    expect(view.endDay).toBe("2027-01-10");
    expect(view.days.map((d) => d.dayIndex)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("changes its day at 04:00", () => {
    expect(compute([], "2027-01-06T03:59:00+01:00").dayIndexToday).toBe(2);
    expect(compute([], "2027-01-06T04:00:00+01:00").dayIndexToday).toBe(3);
  });

  it("stays on day 7 through the night after it", () => {
    const night = compute(
      [reading("2027-01-11T01:00:00+01:00")],
      "2027-01-11T01:01:00+01:00",
    );
    expect(night.dayIndexToday).toBe(7);
    expect(night.nextStep?.slot).toBe("evening");
    expect(compute([], "2027-01-11T03:59:00+01:00").dayIndexToday).toBe(7);
    expect("dayIndexToday" in compute([], "2027-01-11T04:00:00+01:00")).toBe(
      false,
    );
  });

  it("stays over once a newer week has begun, whatever becomes of its readings", () => {
    const left = [reading("2027-01-10T18:00:00+01:00")];
    const now = "2027-01-10T18:03:00+01:00";
    expect(compute(left, now).status).toBe("active");
    const over = compute(left, now, {}, { newerBegun: true });
    expect(over.status).toBe("completed");
    expect("dayIndexToday" in over).toBe(false);
    expect("nextStep" in over).toBe(false);
    const cancelled = compute(
      left,
      now,
      { cancelledAt: new Date("2027-01-08T12:00:00Z") },
      { newerBegun: true },
    );
    expect(cancelled.status).toBe("cancelled");
  });

  it("begins on the day whose windows are running", () => {
    expect(
      bpWeekStartDay("today", new Date("2027-01-04T01:00:00+01:00"), TZ),
    ).toBe("2027-01-03");
    expect(
      bpWeekStartDay("tomorrow", new Date("2027-01-04T01:00:00+01:00"), TZ),
    ).toBe("2027-01-04");
    expect(
      bpWeekStartDay("today", new Date("2027-01-04T04:00:00+01:00"), TZ),
    ).toBe("2027-01-04");
    // So a reading taken right after a start at night is day 1's, and waits.
    const view = compute(
      [reading("2027-01-04T01:05:00+01:00")],
      "2027-01-04T01:06:00+01:00",
      { startDay: "2027-01-03" },
    );
    expect(view.dayIndexToday).toBe(1);
    expect(view.days[0].evening.state).toBe("one");
    expect(view.nextStep?.slot).toBe("evening");
  });

  it("completes with the last evening's pair, or at 04:00 after it", () => {
    const last = [
      reading("2027-01-10T20:00:00+01:00"),
      reading("2027-01-10T20:02:00+01:00"),
    ];
    const done = compute(last, "2027-01-10T20:05:00+01:00");
    expect(done.status).toBe("completed");
    expect("dayIndexToday" in done).toBe(false);
    expect(compute([], "2027-01-11T03:59:00+01:00").status).toBe("active");
    expect(compute([], "2027-01-11T04:00:00+01:00").status).toBe("completed");
  });

  it("a cancelled week stands as it stood when it was cancelled", () => {
    const view = compute(
      [
        reading(day2("07:00:00")),
        reading(day2("07:02:00")),
        reading("2027-01-06T07:00:00+01:00"),
        reading("2027-01-06T07:02:00+01:00"),
      ],
      AFTER,
      { cancelledAt: new Date("2027-01-05T12:30:00Z") },
    );
    expect(view.status).toBe("cancelled");
    expect(view.progress.countedReadings).toBe(2);
    expect(view.days[2].morning).toEqual({ state: "upcoming", readings: [] });
    expect("nextStep" in view).toBe(false);
    expect("dayIndexToday" in view).toBe(false);
  });
});
