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
  slotDosesAt(med, tz, [slot]).publish(slot, { open: true });
const units = (med: SlotDoseMedication, slot: Date, tz = TZ) =>
  slotDosesAt(med, tz, [slot]).units(slot);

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
    const med = medication([
      plan("a", { dose: "1 tablets", unitsPerDose: 2 }),
    ]);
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

  it("reads the amount of the plan that was in force", () => {
    const med = medication(live, {
      scheduleRevisions: [revision({ dose: "2 tablets", unitsPerDose: 2 })],
    });
    const doses = slotDosesAt(med, TZ, [before, after]);
    expect(doses.publish(before)).toMatchObject({
      dose: "2 tablets",
      units: 2,
    });
    expect(doses.units(before).units).toBe(2);
    expect(doses.units(after).units).toBe(3);
  });

  it("claims nothing for today's plan or an archived one without a text", () => {
    const med = medication(live, {
      scheduleRevisions: [revision({ dose: null })],
    });
    const doses = slotDosesAt(med, TZ, [before, after]);
    expect(doses.publish(before)).toBeNull();
    expect(doses.publish(after)).toBeNull();
    expect(doses.publish(after, { open: true })?.dose).toBe("3 tablets");
  });
});

describe("zones and clock changes", () => {
  const med = medication([
    plan("night", { timesOfDay: ["02:30"], dose: "2 tablets", unitsPerDose: 2 }),
    plan("early", { timesOfDay: ["03:30"], dose: "3 tablets", unitsPerDose: 3 }),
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
    const med = medication([plan("a", { unitsPerDose: 2 })]);
    // Stored for 08:00 in Berlin, read after the profile zone changed.
    const slot = at("2026-01-13T07:00:00Z");
    const taken = at("2026-01-13T07:10:00Z");
    const doses = slotDosesAt(med, "America/New_York", [slot]);
    expect(doses.units(slot, taken).units).toBe(2);
    expect(doses.units(slot, slot).units).toBe(1);
  });

  it("belongs to a rolling plan, whose slots stand at the takes", () => {
    const med = medication([
      plan("a", { rrule: null, rollingIntervalDays: 3, unitsPerDose: 2 }),
    ]);
    expect(units(med, at("2026-01-13T12:17:00Z")).units).toBe(2);
  });
});
