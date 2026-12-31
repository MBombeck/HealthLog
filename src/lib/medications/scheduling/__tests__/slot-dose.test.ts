/**
 * The amount of a slot comes from the plan the slot belongs to.
 */
import { describe, expect, it } from "vitest";

import {
  slotDosesAt,
  type SlotDoseMedication,
  type SlotDoseScheduleRow,
} from "@/lib/medications/scheduling/slot-dose";

const TZ = "Europe/Berlin";
const at = (iso: string) => new Date(iso);

function plan(
  id: string,
  over: Partial<SlotDoseScheduleRow> = {},
): SlotDoseScheduleRow {
  const timesOfDay = over.timesOfDay ?? ["08:00"];
  return {
    id,
    windowStart: timesOfDay[0]!,
    windowEnd: timesOfDay[0]!,
    daysOfWeek: null,
    timesOfDay,
    reminderGraceMinutes: null,
    rrule: "FREQ=DAILY",
    rollingIntervalDays: null,
    dose: null,
    unitsPerDose: null,
    ...over,
  };
}

function medication(
  schedules: SlotDoseScheduleRow[],
  over: Partial<SlotDoseMedication> = {},
): SlotDoseMedication {
  return {
    id: "m",
    dose: "1 tablets",
    unitsPerDose: 1,
    startsOn: null,
    endsOn: null,
    endedAt: null,
    oneShot: false,
    createdAt: at("2025-01-01T00:00:00Z"),
    schedules,
    ...over,
  };
}

const openDose = (med: SlotDoseMedication, slot: Date, tz = TZ) =>
  slotDosesAt(med, tz, [slot]).publish(slot);
const units = (med: SlotDoseMedication, slot: Date, tz = TZ) =>
  slotDosesAt(med, tz, [slot]).units(slot);
/** A dose on no slot, stored on its own take. */
const adHoc = (med: SlotDoseMedication, taken: Date, pinned = false) =>
  slotDosesAt(med, TZ, [taken]).units(taken, {
    takenAt: taken,
    attributionSource: pinned ? "USER_PIN" : "AUTO",
  });
const HINT = {
  dose: null,
  units: null,
  unit: null,
  differs: true,
  ambiguous: false,
};
const prn = (id: string, over: Partial<SlotDoseScheduleRow> = {}) =>
  plan(id, { rrule: null, scheduleType: "PRN", ...over });
const rolling = (
  id: string,
  days: number,
  over: Partial<SlotDoseScheduleRow> = {},
) => plan(id, { rrule: null, rollingIntervalDays: days, ...over });

describe("a weekday split at one time of day", () => {
  const med = medication([
    plan("mo", {
      rrule: "FREQ=WEEKLY;BYDAY=MO",
      dose: "1 tablets",
      unitsPerDose: 1,
    }),
    plan("tu", {
      rrule: "FREQ=WEEKLY;BYDAY=TU",
      dose: "0.5 tablets",
      unitsPerDose: 0.5,
    }),
  ]);

  it("gives each day the amount of its own plan", () => {
    const monday = at("2026-01-12T07:00:00Z");
    const tuesday = at("2026-01-13T07:00:00Z");
    expect(openDose(med, monday)).toMatchObject({
      dose: "1 tablets",
      units: 1,
      differs: false,
    });
    expect(openDose(med, tuesday)).toEqual({
      dose: "0.5 tablets",
      units: 0.5,
      unit: "tablets",
      differs: true,
      ambiguous: false,
    });
    expect(units(med, tuesday)).toEqual({ units: 0.5, ambiguous: false });
  });
});

describe("what a plan without a text of its own is called", () => {
  const morning = at("2026-01-13T07:00:00Z");
  const evening = at("2026-01-13T19:00:00Z");
  const twoTimes = (a: number | null, b: number | null) => [
    plan("a", { unitsPerDose: a }),
    plan("b", { timesOfDay: ["20:00"], unitsPerDose: b }),
  ];

  it("counts when the medication's text is a count that matches its units", () => {
    const med = medication(twoTimes(null, 2));
    expect(openDose(med, morning)).toMatchObject({
      dose: "1 tablets",
      differs: false,
    });
    expect(openDose(med, evening)).toEqual({
      dose: null,
      units: 2,
      unit: "tablets",
      differs: true,
      ambiguous: false,
    });
  });

  it("keeps the medication's text when every plan takes the same count", () => {
    const med = medication(twoTimes(2, 2), { dose: "10 mg" });
    for (const slot of [morning, evening]) {
      expect(openDose(med, slot)).toMatchObject({
        dose: "10 mg",
        units: 2,
        unit: null,
        differs: false,
      });
    }
  });

  it("names no amount for either time when a strength splits by count", () => {
    const med = medication(twoTimes(null, 2), { dose: "10 mg" });
    for (const slot of [morning, evening]) {
      expect(openDose(med, slot)).toMatchObject({
        dose: null,
        unit: null,
        differs: true,
      });
    }
  });

  it("compares only the plans without a text of their own", () => {
    const med = medication(
      [
        plan("a"),
        plan("b", {
          timesOfDay: ["20:00"],
          dose: "10 mg",
          unitsPerDose: 2,
        }),
      ],
      { dose: "5 mg" },
    );
    expect(openDose(med, morning)).toMatchObject({
      dose: "5 mg",
      differs: false,
    });
    expect(openDose(med, evening)).toMatchObject({
      dose: "10 mg",
      differs: true,
    });
  });
});

describe("texts and counts that contradict each other", () => {
  const morning = at("2026-01-13T07:00:00Z");
  const evening = at("2026-01-13T19:00:00Z");

  it("names nothing for a plan whose own count text is out of date", () => {
    const med = medication([plan("a", { dose: "1 tablets", unitsPerDose: 2 })]);
    expect(openDose(med, morning)).toEqual({
      dose: null,
      units: 2,
      unit: null,
      differs: true,
      ambiguous: false,
    });
  });

  it("takes a plan's count text as it is when the plan has no units", () => {
    const med = medication([plan("a", { dose: "2 tablets" })], {
      dose: "10 mg",
    });
    expect(openDose(med, morning)?.dose).toBe("2 tablets");
  });

  it("does not lend the medication's text to a slot of another count", () => {
    const med = medication(
      [
        plan("a", { dose: "5 mg" }),
        plan("b", { timesOfDay: ["20:00"], unitsPerDose: 2 }),
      ],
      { dose: "5 mg" },
    );
    expect(openDose(med, morning)?.dose).toBe("5 mg");
    expect(openDose(med, evening)).toMatchObject({
      dose: null,
      units: 2,
      differs: true,
    });
  });

  it("keeps the medication's text while no plan has units of its own", () => {
    // "2 tablets" beside the default of one unit: nothing was set per time.
    const med = medication([plan("a")], { dose: "2 tablets" });
    expect(openDose(med, morning)).toMatchObject({
      dose: "2 tablets",
      differs: false,
    });
  });

  it("never lends a text that names another count itself", () => {
    const med = medication([plan("a", { unitsPerDose: 2 })], {
      unitsPerDose: 2,
    });
    expect(openDose(med, morning)).toMatchObject({ dose: null, differs: true });
  });
});

describe("two plans on one instant", () => {
  it("is ambiguous when the amounts differ, and never their sum", () => {
    const slot = at("2026-01-13T07:00:00Z");
    const med = medication([
      plan("a", { dose: "2 tablets", unitsPerDose: 2 }),
      plan("b", { dose: "3 tablets", unitsPerDose: 3 }),
    ]);
    expect(openDose(med, slot)).toEqual({
      dose: null,
      units: null,
      unit: null,
      differs: true,
      ambiguous: true,
    });
    expect(units(med, slot)).toEqual({ units: 1, ambiguous: true });
  });

  it("is one amount when they agree", () => {
    const slot = at("2026-01-13T07:00:00Z");
    const med = medication([
      plan("a", { dose: "2 tablets", unitsPerDose: 2 }),
      plan("b", { dose: "2 tablets", unitsPerDose: 2 }),
    ]);
    expect(openDose(med, slot)).toMatchObject({
      dose: "2 tablets",
      ambiguous: false,
    });
  });
});

describe("the past", () => {
  const revision = (entry: object) => ({
    id: "r",
    validFrom: at("2025-01-01T00:00:00Z"),
    validUntil: at("2026-01-10T12:00:00Z"),
    payload: [
      {
        timesOfDay: ["08:00"],
        windowStart: "08:00",
        windowEnd: "08:00",
        rrule: "FREQ=DAILY",
        ...entry,
      },
    ],
  });
  const live = [plan("a", { dose: "3 tablets", unitsPerDose: 3 })];
  const before = at("2026-01-09T07:00:00Z");
  const after = at("2026-01-11T07:00:00Z");

  it("counts by the plan that was in force and points to the plan", () => {
    const med = medication(live, {
      scheduleRevisions: [revision({ dose: "2 tablets", unitsPerDose: 2 })],
    });
    const doses = slotDosesAt(med, TZ, [before, after]);
    // Offered as today's three it would leave the supply as two.
    expect(doses.publish(before)).toEqual(HINT);
    expect(doses.units(before).units).toBe(2);
    expect(doses.units(after).units).toBe(3);
  });

  it("keeps the amount of an archived plan that only had another time", () => {
    const today = { dose: "2 tablets", unitsPerDose: 2 };
    const med = medication([plan("a", { timesOfDay: ["09:00"], ...today })], {
      scheduleRevisions: [revision(today)],
    });
    expect(openDose(med, before)).toMatchObject({
      dose: "2 tablets",
      units: 2,
    });
    expect(units(med, before).units).toBe(2);
  });

  it.each([
    [
      "text",
      { dose: "10 mg", unitsPerDose: 1 },
      { dose: "5 mg", unitsPerDose: 1 },
    ],
    ["count", { dose: null, unitsPerDose: 2 }, { dose: null, unitsPerDose: 1 }],
    ["own amount", { dose: null, unitsPerDose: null }, { unitsPerDose: 2 }],
  ])("points to the plan where the %s changed", (_what, then, now) => {
    const med = medication([plan("a", { timesOfDay: ["09:00"], ...now })], {
      scheduleRevisions: [revision(then)],
    });
    expect(openDose(med, before)).toEqual(HINT);
  });

  it("names the medication's amount for an archived plan without its own", () => {
    const med = medication([plan("a", { timesOfDay: ["09:00"] })], {
      scheduleRevisions: [revision({ dose: null, unitsPerDose: null })],
    });
    expect(openDose(med, before)?.dose).toBe("1 tablets");
  });

  it("counts by today's plan where the archived one recorded no units", () => {
    // Only the evening moved, before the units were archived with a plan.
    const evening = { timesOfDay: ["20:00"], windowStart: "20:00" };
    const archived = revision({ dose: "2 tablets" });
    archived.payload.push({ ...archived.payload[0]!, ...evening });
    const med = medication(
      [
        plan("a", { dose: "2 tablets", unitsPerDose: 2 }),
        plan("b", { timesOfDay: ["21:00"], unitsPerDose: 0.5 }),
        plan("mo", { rrule: "FREQ=WEEKLY;BYDAY=MO", unitsPerDose: 4 }),
      ],
      { scheduleRevisions: [archived] },
    );
    expect(units(med, before)).toEqual({ units: 2, ambiguous: false });
    // Nothing today stands for 20:00, and the plans differ: said, not hidden.
    expect(units(med, at("2026-01-09T19:00:00Z"))).toEqual({
      units: 1,
      ambiguous: true,
    });
  });
});

describe("zones and clock changes", () => {
  const med = medication([
    plan("night", {
      timesOfDay: ["02:30"],
      dose: "2 tablets",
      unitsPerDose: 2,
    }),
    plan("early", {
      timesOfDay: ["03:30"],
      dose: "3 tablets",
      unitsPerDose: 3,
    }),
  ]);

  it("reads the slot on the person's clock", () => {
    const slot = at("2026-01-13T07:30:00Z"); // 02:30 in New York
    expect(units(med, slot, "America/New_York").units).toBe(2);
  });

  it("keeps the plan of a dose the skipped hour moved", () => {
    // 02:30 does not exist on 2026-03-29; alone it stands at 03:30.
    const alone = medication([med.schedules[0]!]);
    expect(units(alone, at("2026-03-29T01:30:00Z")).units).toBe(2);
    // With the 03:30 plan beside it both stand there, and they disagree.
    expect(openDose(med, at("2026-03-29T01:30:00Z"))?.ambiguous).toBe(true);
  });

  it("knows both passes of the repeated hour", () => {
    expect(units(med, at("2026-10-25T00:30:00Z")).units).toBe(2);
    expect(units(med, at("2026-10-25T01:30:00Z")).units).toBe(2);
    expect(units(med, at("2026-10-25T02:30:00Z")).units).toBe(3);
  });
});

describe("a dose on no slot", () => {
  it("is for the medication's own amount and publishes none", () => {
    const med = medication([plan("a", { unitsPerDose: 2 })]);
    const extra = at("2026-01-13T12:17:00Z");
    expect(units(med, extra)).toEqual({ units: 1, ambiguous: false });
    expect(openDose(med, extra)).toBeNull();
  });

  it("stays with its plan when only its time moved", () => {
    // Stored for 08:00 in Berlin, read after the profile zone changed.
    const slot = at("2026-01-13T07:00:00Z");
    const taken = at("2026-01-13T07:10:00Z");
    for (const asNeeded of [[], [prn("p", { unitsPerDose: 0.5 })]]) {
      const med = medication([plan("a", { unitsPerDose: 2 }), ...asNeeded]);
      const doses = slotDosesAt(med, "America/New_York", [slot]);
      expect(doses.units(slot, { takenAt: taken }).units).toBe(2);
    }
    const med = medication([plan("a", { unitsPerDose: 2 })]);
    const doses = slotDosesAt(med, "America/New_York", [slot]);
    expect(doses.units(slot, { takenAt: slot }).units).toBe(1);
  });

  const taken = at("2026-01-13T12:17:00Z");

  it("takes the as-needed plan's units, whatever stands beside it", () => {
    const asNeeded = prn("p", { dose: "2 tablets", unitsPerDose: 2 });
    for (const beside of [
      [],
      [plan("a", { unitsPerDose: 3 })],
      [rolling("r", 3, { unitsPerDose: 4 })],
    ]) {
      const med = medication([asNeeded, ...beside]);
      expect(adHoc(med, taken)).toEqual({ units: 2, ambiguous: false });
    }
    // The take was corrected and its anchor kept.
    const later = at("2026-01-13T12:47:00Z");
    expect(
      slotDosesAt(medication([asNeeded]), TZ, [taken]).units(taken, {
        takenAt: later,
      }).units,
    ).toBe(2);
  });

  it("takes the medication's units beside scheduled plans only", () => {
    const fixed = medication([plan("a", { unitsPerDose: 2 })]);
    expect(adHoc(fixed, taken).units).toBe(1);
    // An extra dose at the very minute of a slot is still an extra one.
    expect(adHoc(fixed, at("2026-01-13T07:00:00Z"), true).units).toBe(1);
    const weekly = medication([
      plan("a", { unitsPerDose: 1 }),
      rolling("r", 7, { timesOfDay: ["20:00"], unitsPerDose: 4 }),
    ]);
    expect(adHoc(weekly, taken).units).toBe(1);
  });

  it("takes the medication's units when as-needed plans disagree", () => {
    const med = medication([
      prn("p", { unitsPerDose: 2 }),
      prn("q", { unitsPerDose: 3 }),
    ]);
    expect(adHoc(med, taken)).toEqual({ units: 1, ambiguous: true });
  });

  it("belongs to a plan counted from the last dose when it stands alone", () => {
    const med = medication([rolling("a", 3, { unitsPerDose: 2 })]);
    expect(units(med, taken).units).toBe(2);
    expect(adHoc(med, taken).units).toBe(2);
    // The intake form cannot tell its dose from an extra one.
    expect(adHoc(med, taken, true).units).toBe(2);
  });

  it("counts an as-needed dose by the plan of its time", () => {
    const med = medication([prn("p", { unitsPerDose: 3 })], {
      scheduleRevisions: [
        {
          id: "r",
          validFrom: at("2025-01-01T00:00:00Z"),
          validUntil: at("2026-01-20T12:00:00Z"),
          payload: [{ scheduleType: "PRN", dose: null, unitsPerDose: 2 }],
        },
      ],
    });
    expect(adHoc(med, taken).units).toBe(2);
    expect(adHoc(med, at("2026-01-21T12:17:00Z")).units).toBe(3);
  });
});

describe("a plan counted from the last dose beside another", () => {
  const slot = at("2026-01-13T07:00:00Z");
  const rowsOf = (takes: Date[]) =>
    takes.map((takenAt) => ({
      scheduledFor: takenAt,
      takenAt,
      skipped: false,
    }));
  /** Both plans, the first dose of the day they start on taken. */
  const both = (firstTaken?: Date) =>
    medication(
      [
        plan("d", { dose: "1 tablets", unitsPerDose: 1 }),
        rolling("r", 3, { dose: "3 tablets", unitsPerDose: 3 }),
      ],
      {
        startsOn:
          firstTaken &&
          at(`${firstTaken.toISOString().slice(0, 10)}T00:00:00Z`),
        rollingRows: firstTaken && [
          {
            scheduledFor: at(
              `${firstTaken.toISOString().slice(0, 10)}T07:00:00Z`,
            ),
            takenAt: firstTaken,
            skipped: false,
          },
        ],
      },
    );

  it("is ambiguous where both have a slot, asked for either plan", () => {
    const med = both(at("2026-01-10T07:05:00Z"));
    const doses = slotDosesAt(med, TZ, [slot]);
    for (const id of [undefined, "d", "r"]) {
      expect(doses.publish(slot, id)?.ambiguous).toBe(true);
    }
    expect(doses.units(slot, { takenAt: at("2026-01-13T07:05:00Z") })).toEqual({
      units: 1,
      ambiguous: true,
    });
  });

  it.each([
    ["skip", "2026-03-22T01:30:00Z", "2026-03-29T01:30:00Z"],
    ["repeat", "2026-10-18T00:30:00Z", "2026-10-25T00:30:00Z"],
  ])("is ambiguous on the night the clocks %s both times", (_, last, due) => {
    const night = { timesOfDay: ["02:30"] };
    const med = medication(
      [
        plan("d", { ...night, dose: "1 tablets", unitsPerDose: 1 }),
        rolling("r", 7, { ...night, dose: "3 tablets", unitsPerDose: 3 }),
      ],
      {
        startsOn: at(`${last.slice(0, 10)}T00:00:00Z`),
        rollingRows: rowsOf([at(last)]),
      },
    );
    expect(openDose(med, at(due))?.ambiguous).toBe(true);
  });

  it("is the daily plan's on a day the other is not due", () => {
    const med = both(at("2026-01-12T07:05:00Z"));
    expect(openDose(med, slot)).toMatchObject({ dose: "1 tablets" });
  });

  it("is the plan of that time of day where the last take moved it on", () => {
    // Beside the morning dose the evening plan stays where its own put it.
    const evening = at("2026-01-13T19:00:00Z");
    const med = medication(
      [
        plan("d", { dose: "1 tablets", unitsPerDose: 1 }),
        rolling("r", 3, {
          timesOfDay: ["20:00"],
          dose: "3 tablets",
          unitsPerDose: 3,
        }),
      ],
      {
        rollingRows: rowsOf([
          at("2026-01-10T19:00:00Z"),
          at("2026-01-13T07:02:00Z"),
        ]),
      },
    );
    const doses = slotDosesAt(med, TZ, [evening]);
    const shown = doses.publish(evening);
    expect(shown?.dose).toBe("3 tablets");
    expect(
      doses.units(evening, { takenAt: at("2026-01-13T19:04:00Z") }),
    ).toEqual({ units: shown?.units, ambiguous: false });
  });

  it("is never settled without the takes", () => {
    expect(openDose(both(), slot)?.ambiguous).toBe(true);
  });
});

it("keeps plans one minute apart apart", () => {
  const med = medication([
    plan("a", { dose: "2 tablets", unitsPerDose: 2 }),
    plan("b", { timesOfDay: ["08:01"], unitsPerDose: 1 }),
  ]);
  expect(openDose(med, at("2026-01-13T07:00:00Z"))?.dose).toBe("2 tablets");
  expect(openDose(med, at("2026-01-13T07:01:00Z"))?.dose).toBe("1 tablets");
});
